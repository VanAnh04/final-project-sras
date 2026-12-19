package com.sras.backend.service.impl;

import com.sras.backend.dto.request.AssignStaffRequest;
import com.sras.backend.dto.request.CreateRescueRequestRequest;
import com.sras.backend.dto.request.CustomerCounterBomRequest;
import com.sras.backend.dto.request.ReportBomDonRequest;
import com.sras.backend.dto.response.CheckDepositStatusResponse;
import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.entity.Complaint;
import com.sras.backend.entity.CustomerVehicle;
import com.sras.backend.entity.DispatchConfig;
import com.sras.backend.entity.DispatchOffer;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageStaff;
import com.sras.backend.entity.LocationTrack;
import com.sras.backend.entity.Payment;
import com.sras.backend.entity.RescuePricingConfig;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.RescueRequestItem;
import com.sras.backend.entity.RescueRequestPhoto;
import com.sras.backend.entity.RescueStatusHistory;
import com.sras.backend.entity.RescueVehicle;
import com.sras.backend.entity.SystemWallet;
import com.sras.backend.entity.User;
import com.sras.backend.entity.WalletTransaction;
import com.sras.backend.entity.enums.ActorType;
import com.sras.backend.entity.enums.CancelledBy;
import com.sras.backend.entity.enums.Capability;
import com.sras.backend.entity.enums.ComplaintStatus;
import com.sras.backend.entity.enums.ComplaintTargetType;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.ItemPhase;
import com.sras.backend.entity.enums.ItemStatus;
import com.sras.backend.entity.enums.NotificationType;
import com.sras.backend.entity.enums.OfferStatus;
import com.sras.backend.entity.enums.PaymentStatus;
import com.sras.backend.entity.enums.PaymentType;
import com.sras.backend.entity.enums.PhotoType;
import com.sras.backend.entity.enums.RequestPaymentMethod;
import com.sras.backend.entity.enums.RescueStatus;
import com.sras.backend.entity.enums.UserRole;
import com.sras.backend.entity.enums.VehicleType;
import com.sras.backend.entity.enums.WalletTxnType;
import com.sras.backend.entity.enums.WalletType;
import com.sras.backend.entity.enums.WorkStatus;
import com.sras.backend.exception.BadRequestException;
import com.sras.backend.exception.ResourceNotFoundException;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.ComplaintRepository;
import com.sras.backend.repository.CustomerVehicleRepository;
import com.sras.backend.repository.DispatchOfferRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.LocationTrackRepository;
import com.sras.backend.repository.PaymentRepository;
import com.sras.backend.repository.RatingRepository;
import com.sras.backend.repository.RescuePricingConfigRepository;
import com.sras.backend.repository.RescueRequestItemRepository;
import com.sras.backend.repository.RescueRequestPhotoRepository;
import com.sras.backend.util.RescueStaffLockRules;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.RescueStatusHistoryRepository;
import com.sras.backend.repository.RescueVehicleRepository;
import com.sras.backend.repository.ServiceRepository;
import com.sras.backend.repository.SystemWalletRepository;
import com.sras.backend.repository.UserRepository;
import com.sras.backend.repository.WalletTransactionRepository;
import com.sras.backend.repository.RescueRequestItemRepository;
import com.sras.backend.repository.ServiceRepository;
import com.sras.backend.repository.SystemWalletRepository;
import com.sras.backend.repository.UserRepository;
import com.sras.backend.repository.WalletTransactionRepository;
import com.sras.backend.service.DispatchScoringService;
import com.sras.backend.service.InventoryService;
import com.sras.backend.service.NotificationService;
import com.sras.backend.service.RescuePricingConfigService;
import com.sras.backend.service.RescueRequestService;
import com.sras.backend.service.RoutingService;
import com.sras.backend.util.PhoneUtils;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Slf4j
public class RescueRequestServiceImpl implements RescueRequestService {

    private static final short DEFAULT_RADIUS_KM = 15;
    /** Mỗi lần hết gara thì nới bán kính thêm bấy nhiêu km. */
    private static final short RADIUS_STEP_KM = 10;
    /** Nới tối đa tới đây; vẫn không có gara thì báo NO_GARAGE_FOUND. */
    private static final short MAX_RADIUS_KM = 50;
    private static final int OFFER_TTL_SECONDS = 90;

    /**
     * Số dư ví tín dụng tối thiểu để Gara đủ điều kiện nhận đơn cứu hộ (500.000
     * VNĐ).
     */
    public static final long MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS = 500_000L;
    /** Khách chỉ chia sẻ vị trí khi đã có nhân viên và xe chưa tới nơi. */
    private static final List<RescueStatus> CUSTOMER_SHARE_STATUSES = List.of(RescueStatus.ASSIGNED, RescueStatus.EN_ROUTE);
    /** Khách đi xa điểm đang tới hơn mức này thì xe đổi sang vị trí mới của khách. */
    private static final double MEET_POINT_SHIFT_KM = 0.1;
    /** GPS kém hơn mức này thì một điểm nhảy cũng vượt ngưỡng trên, không đủ tin để đổi tuyến. */
    private static final double MEET_POINT_MAX_ACCURACY_M = 50;
    /** Số ảnh hiện trường tối đa thợ gửi kèm một báo giá. */
    static final int MAX_QUOTE_PHOTOS = 3;

    private final RescueRequestRepository rescueRequestRepository;
    private final DispatchOfferRepository dispatchOfferRepository;
    private final RescueStatusHistoryRepository statusHistoryRepository;
    private final RescueRequestPhotoRepository photoRepository;
    private final GarageRepository garageRepository;
    private final GarageStaffRepository garageStaffRepository;
    private final RescueVehicleRepository rescueVehicleRepository;
    private final CustomerVehicleRepository customerVehicleRepository;
    private final RatingRepository ratingRepository;
    private final RescueRequestItemRepository rescueRequestItemRepository;
    private final ServiceRepository serviceRepository;
    private final RescuePricingConfigService pricingConfigService;
    private final RoutingService routingService;
    private final DispatchScoringService dispatchScoringService;
    private final NotificationService notificationService;
    private final InventoryService inventoryService;
    private final WalletTransactionRepository walletTransactionRepository;
    private final SystemWalletRepository systemWalletRepository;
    private final UserRepository userRepository;
    private final ComplaintRepository complaintRepository;
    private final RescuePricingConfigRepository rescuePricingConfigRepository;
    private final LocationTrackRepository locationTrackRepository;
    private final PaymentRepository paymentRepository;
    private final RescueNotifier rescueNotifier;

    /**
     * Giải phóng nhân viên & xe cứu hộ về FREE một cách an toàn:
     * chỉ chuyển sang FREE nếu KHÔNG còn đơn cứu hộ hiện trường nào khác (khác {@code req.getId()})
     * đang chiếm dụng nhân viên / xe đó. Tránh giải phóng nhầm khi đơn cũ nằm xưởng 2–3 ngày được thanh toán PAID
     * đúng lúc thợ hoặc xe cứu hộ đang chạy một đơn mới ngoài đường.
     */
    private void releaseStaffAndVehicleIfIdle(RescueRequest req) {
        if (req == null) {
            return;
        }
        if (req.getStaff() != null
                && !rescueRequestRepository.existsFieldBusyOrderForStaff(req.getStaff(), req.getId())) {
            req.getStaff().setStatus(WorkStatus.FREE);
            garageStaffRepository.save(req.getStaff());
        }
        if (req.getRescueVehicle() != null
                && !rescueRequestRepository.existsFieldBusyOrderForVehicle(req.getRescueVehicle(), req.getId())) {
            req.getRescueVehicle().setStatus(WorkStatus.FREE);
            rescueVehicleRepository.save(req.getRescueVehicle());
        }
    }

    /**
     * {@code POST /rescue-requests/{id}/pay} là MOCK — đặt PAID mà không thu tiền
     * thật.
     * Production phải tắt (PAYMENT_MOCK_TRANSFER_ENABLED=false).
     */
    @Value("${app.payment.mock-transfer-enabled:true}")
    private boolean mockTransferEnabled = true;

    // ─────────────────────────── Khách tạo yêu cầu ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse createRequest(User customer, CreateRescueRequestRequest req,
            HttpServletRequest httpRequest) {
        RescueRequest r = new RescueRequest();
        r.setCode(generateCode());
        r.setCustomer(customer);
        r.setVehicleType(req.getVehicleType());
        r.setSymptom(req.getSymptom().trim());
        r.setPickupLat(req.getPickupLat());
        r.setPickupLng(req.getPickupLng());
        r.setPickupAddress(req.getPickupAddress());
        r.setLocationNote(req.getLocationNote());
        r.setIssueType(req.getIssueType());
        r.setContactPhone(req.getContactPhone() != null && !req.getContactPhone().isBlank()
                ? req.getContactPhone().trim() : customer.getPhone());
        // Khách hàng bắt buộc phải có Số điện thoại đã xác thực OTP để cứu hộ viên liên hệ
        if (customer.getPhone() == null || customer.getPhone().isBlank()
                || !Boolean.TRUE.equals(customer.getIsPhoneVerified())) {
            throw new BadRequestException("Vui lòng xác thực số điện thoại của bạn trước khi đặt yêu cầu cứu hộ.");
        }
        r.setPaymentMethod(req.getPaymentMethod() != null ? req.getPaymentMethod() : RequestPaymentMethod.CASH);
        r.setStatus(RescueStatus.SEARCHING);
        r.setSearchRadiusKm(DEFAULT_RADIUS_KM);
        String resolvedDeviceId = resolveClientDeviceId(req.getDeviceId(), httpRequest);
        r.setCustomerIpAddress(resolvedDeviceId);

        // Kiểm tra điều kiện đặt cọc chống boom đơn (theo Tài khoản & Thiết bị)
        CheckDepositStatusResponse depositCheck = checkDepositRequirement(customer, r.getCustomerIpAddress(),
                httpRequest);
        boolean isDepositRequired = Boolean.TRUE.equals(depositCheck.getDepositRequired());
        long savedDepositBal = customer.getDepositBalance() != null ? customer.getDepositBalance() : 0L;

        // Nếu thuộc diện bắt cọc HOẶC tài khoản đang có sẵn tiền cọc bảo lưu từ lần hủy
        // đơn trước
        boolean autoUsedSavedDeposit = false;
        if (isDepositRequired || savedDepositBal >= 50000L) {
            r.setDepositRequired(true);
            r.setDepositAmount(50000L);
            if (savedDepositBal >= 50000L) {
                customer.setDepositBalance(savedDepositBal - 50000L);
                userRepository.save(customer);
                r.setDepositStatus("PAID");
                r.setDepositPaidAt(OffsetDateTime.now());
                autoUsedSavedDeposit = true;

                // Đưa 50.000đ từ số dư bảo lưu của khách vào Ví tổng Hệ Thống (Sàn tạm giữ)
                SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                        .orElseGet(() -> {
                            SystemWallet sw = new SystemWallet();
                            sw.setBalance(0L);
                            sw.setTotalCommissionCollected(0L);
                            return systemWalletRepository.save(sw);
                        });
                sysWallet.setBalance((sysWallet.getBalance() != null ? sysWallet.getBalance() : 0L) + 50000L);
                systemWalletRepository.save(sysWallet);
            } else {
                r.setDepositStatus("PENDING");
            }
        } else {
            r.setDepositRequired(false);
            r.setDepositAmount(0L);
            r.setDepositStatus("NONE");
        }

        if (req.getCustomerVehicleId() != null) {
            CustomerVehicle cv = customerVehicleRepository.findById(req.getCustomerVehicleId()).orElse(null);
            if (cv != null && cv.getCustomer().getId().equals(customer.getId())) {
                r.setCustomerVehicle(cv);
            }
        }

        // Nếu khách chọn đích danh gara: kiểm tra điều kiện gara và gán sẵn
        if (req.getGarageId() != null) {
            Garage chosenGarage = garageRepository.findById(req.getGarageId())
                    .orElseThrow(() -> new BadRequestException("Không tìm thấy Gara đã chọn"));
            if (chosenGarage.getStatus() != GarageStatus.APPROVED) {
                throw new BadRequestException("Gara đã chọn hiện không hoạt động");
            }
            if (!Boolean.TRUE.equals(chosenGarage.getIsOnline())) {
                throw new BadRequestException("Gara đã chọn hiện đang ngoại tuyến");
            }
            if (!capabilityMatches(chosenGarage.getCapability(), req.getVehicleType())) {
                throw new BadRequestException("Gara đã chọn không hỗ trợ loại phương tiện của bạn");
            }
            r.setGarage(chosenGarage);
        }

        RescueRequest saved = rescueRequestRepository.save(r);

        String historyNote = "Khách gửi yêu cầu cứu hộ";
        if (autoUsedSavedDeposit) {
            historyNote = "Khách gửi yêu cầu cứu hộ (Đã tự động dùng 50.000đ tiền cọc bảo lưu trong tài khoản)";
        } else if ("PENDING".equals(saved.getDepositStatus())) {
            historyNote = "Khách gửi yêu cầu cứu hộ (Chờ nộp cọc 50.000đ chống boom đơn trước khi điều phối Gara)";
        }
        recordHistory(saved, null, RescueStatus.SEARCHING, customer, ActorType.CUSTOMER, historyNote);

        // Ảnh xe / hiện trường
        if (req.getPhotoUrls() != null) {
            for (String url : req.getPhotoUrls()) {
                if (url == null || url.isBlank())
                    continue;
                RescueRequestPhoto photo = new RescueRequestPhoto();
                photo.setRequest(saved);
                photo.setPhotoUrl(url.trim());
                photo.setPhotoType(PhotoType.CUSTOMER_ISSUE);
                photo.setUploadedBy(customer);
                photoRepository.save(photo);
            }
        }

        // Chỉ điều phối ngay tới Gara khi KHÔNG đang chờ nộp cọc (NONE hoặc đã PAID từ
        // số dư bảo lưu)
        if (!"PENDING".equals(saved.getDepositStatus())) {
            if (req.getGarageId() != null) {
                // ─── Chế độ "chọn gara trước" ───
                dispatchToChosenGarage(saved, req.getGarageId());
            } else {
                // Điều phối tuần tự: mời gara gần nhất trước, nới bán kính nếu cần.
                boolean sent = dispatchNextGarage(saved);
                if (!sent) {
                    saved.setStatus(RescueStatus.NO_GARAGE_FOUND);
                    refundDepositToCustomerWalletIfApplicable(saved);
                    recordHistory(saved, RescueStatus.SEARCHING, RescueStatus.NO_GARAGE_FOUND, null, ActorType.SYSTEM,
                            "Không tìm thấy gara trong bán kính tối đa " + MAX_RADIUS_KM + "km");
                    rescueNotifier.noGarageFound(saved, null);
                } else if (saved.getStatus() != RescueStatus.ACCEPTED) {
                    // Chưa auto-accept → chờ gara xác nhận.
                    saved.setStatus(RescueStatus.PENDING_GARAGE);
                    recordHistory(saved, RescueStatus.SEARCHING, RescueStatus.PENDING_GARAGE, null, ActorType.SYSTEM,
                            "Đã gửi lời mời tới gara gần nhất (bán kính " + saved.getSearchRadiusKm() + "km)");
                }
            }
            rescueRequestRepository.save(saved);
        }

        log.info("Rescue request {} created by user {} (garageId={}, depositStatus={})", saved.getCode(),
                customer.getId(), req.getGarageId(), saved.getDepositStatus());
        return toResponse(saved);
    }

    /**
     * Gửi lời mời cứu hộ trực tiếp tới gara mà khách hàng đã chủ động lựa chọn.
     */
    private void dispatchToChosenGarage(RescueRequest req, Long garageId) {
        Garage g = garageRepository.findById(garageId)
                .orElseThrow(() -> new BadRequestException("Không tìm thấy Gara đã chọn"));
        if (g.getStatus() != GarageStatus.APPROVED) {
            throw new BadRequestException("Gara đã chọn hiện không hoạt động");
        }
        if (!Boolean.TRUE.equals(g.getIsOnline())) {
            throw new BadRequestException("Gara đã chọn hiện đang ngoại tuyến");
        }
        if (!capabilityMatches(g.getCapability(), req.getVehicleType())) {
            throw new BadRequestException("Gara đã chọn không hỗ trợ loại phương tiện của bạn");
        }

        // Kiểm tra số dư ví ký quỹ / tín dụng của Gara (Tối thiểu 500.000 VNĐ)
        long creditBalance = g.getCreditBalance() != null ? g.getCreditBalance() : 0L;
        if (creditBalance < MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) {
            throw new BadRequestException("Gara đã chọn hiện không đủ điều kiện số dư ví ký quỹ (tối thiểu "
                    + formatVnd(MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS)
                    + ") để tiếp nhận đơn cứu hộ. Vui lòng chọn Gara khác.");
        }

        // Tính cự ly đường bộ thực tế qua Goong API
        double roadDist = routingService.calculateRoadDistanceKm(g.getLat(), g.getLng(), req.getPickupLat(),
                req.getPickupLng(), req.getVehicleType());
        req.setGarage(g);
        req.setDispatchDistanceKm(BigDecimal.valueOf(roadDist).setScale(2, RoundingMode.HALF_UP));
        req.setSearchRadiusKm((short) Math.max(DEFAULT_RADIUS_KM, Math.ceil(roadDist)));
        req.setStatus(RescueStatus.PENDING_GARAGE);

        OffsetDateTime now = OffsetDateTime.now();
        DispatchOffer offer = new DispatchOffer();
        offer.setRequest(req);
        offer.setGarage(g);
        offer.setRank((short) 1);
        offer.setDistanceKm(BigDecimal.valueOf(roadDist).setScale(2, RoundingMode.HALF_UP));
        offer.setEtaMinutes((short) Math.max(5, Math.round(roadDist * 3)));
        long quotedFee = pricingConfigService.calculateRescueFee(req.getVehicleType(), roadDist, now);
        offer.setQuotedFee(quotedFee);
        offer.setQuotedTowingFee(0L);
        offer.setEstimatedObligation(0L);
        offer.setStatus(OfferStatus.SENT);
        offer.setSentAt(now);
        offer.setExpiresAt(now.plusSeconds(OFFER_TTL_SECONDS));
        dispatchOfferRepository.save(offer);

        req.setRescueFee(quotedFee);
        req.setTotalAmount(quotedFee);

        if (Boolean.TRUE.equals(g.getAutoAccept())) {
            acceptOffer(req, g, offer, null, ActorType.SYSTEM, "Gara " + g.getName() + " tự động nhận yêu cầu");
        } else {
            recordHistory(req, RescueStatus.SEARCHING, RescueStatus.PENDING_GARAGE, null, ActorType.SYSTEM,
                    "Đã gửi yêu cầu trực tiếp tới gara " + g.getName());
            rescueNotifier.offerSent(req, g, offer.getDistanceKm());
        }
    }

    /**
     * Điều phối tuần tự: mời DUY NHẤT 1 gara gần nhất chưa từng được mời, trong bán
     * kính
     * hiện tại. Nếu bán kính hiện tại đã hết gara thì nới rộng dần từng bậc tới
     * giới hạn
     * tối đa. Trả về true nếu đã gửi được lời mời cho 1 gara.
     */
    private boolean dispatchNextGarage(RescueRequest req) {
        if (offerNearestGarage(req))
            return true;
        while (req.getSearchRadiusKm() < MAX_RADIUS_KM) {
            short next = (short) Math.min(MAX_RADIUS_KM, req.getSearchRadiusKm() + RADIUS_STEP_KM);
            req.setSearchRadiusKm(next);
            if (offerNearestGarage(req))
                return true;
        }
        return false;
    }

    /**
     * Mời gara có ĐIỂM SỐ CAO NHẤT (Multi-Factor Scoring) CHƯA được mời trong bán
     * kính hiện tại.
     */
    private boolean offerNearestGarage(RescueRequest req) {
        List<Garage> candidates = garageRepository
                .findByStatusAndIsOnlineTrueAndIsDeletedFalse(GarageStatus.APPROVED);

        Set<Long> alreadyOffered = dispatchOfferRepository.findByRequest(req).stream()
                .map(o -> o.getGarage().getId())
                .collect(Collectors.toSet());

        List<Garage> eligibleGarages = new ArrayList<>();
        for (Garage g : candidates) {
            if (g.getLat() == null || g.getLng() == null)
                continue;
            if (alreadyOffered.contains(g.getId()))
                continue;
            if (!capabilityMatches(g.getCapability(), req.getVehicleType()))
                continue;

            // Kiểm tra số dư ví ký quỹ / tín dụng tối thiểu để nhận đơn (500.000 VNĐ)
            long creditBalance = g.getCreditBalance() != null ? g.getCreditBalance() : 0L;
            if (creditBalance < MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) {
                log.info(
                        "Điều phối bỏ qua gara #{} '{}' do số dư ví tín dụng ({}đ) không đủ điều kiện tối thiểu 500.000đ",
                        g.getId(), g.getName(), creditBalance);
                continue;
            }

            // Gara phải có nhân viên rảnh và xe cứu hộ rảnh phù hợp mới được gửi lời mời
            long freeStaff = garageStaffRepository
                    .countByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(g, WorkStatus.FREE);
            if (freeStaff <= 0)
                continue;

            List<RescueVehicle> freeVehicles = rescueVehicleRepository
                    .findByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(g, WorkStatus.FREE);
            boolean hasMatchingVehicle = freeVehicles.stream()
                    .anyMatch(v -> capabilityMatches(v.getCapability(), req.getVehicleType()));
            if (!hasMatchingVehicle)
                continue;

            double dist = haversineKm(req.getPickupLat(), req.getPickupLng(), g.getLat(), g.getLng());
            if (dist <= req.getSearchRadiusKm()) {
                eligibleGarages.add(g);
            }
        }
        if (eligibleGarages.isEmpty())
            return false;

        // 1. Batch load dữ liệu thống kê cho toàn bộ ứng viên trong bán kính
        List<Long> garageIds = eligibleGarages.stream().map(Garage::getId).toList();
        OffsetDateTime now = OffsetDateTime.now();
        OffsetDateTime startOfDay = now.toLocalDate().atStartOfDay().atOffset(now.getOffset());
        OffsetDateTime thirtyDaysAgo = now.minusDays(30);

        // A. Số đơn đã nhận / hoàn thành hôm nay của từng gara
        Map<Long, Long> ordersTodayMap = new HashMap<>();
        List<Object[]> todayRows = rescueRequestRepository.countOrdersTodayBatch(garageIds, startOfDay);
        for (Object[] row : todayRows) {
            if (row != null && row.length >= 2 && row[0] != null && row[1] != null) {
                ordersTodayMap.put(((Number) row[0]).longValue(), ((Number) row[1]).longValue());
            }
        }

        // B. Đánh giá sao trung bình (Rating)
        Map<Long, RatingRepository.GarageRatingAgg> ratingMap = new HashMap<>();
        ratingRepository.aggregateByGarages(garageIds).forEach(a -> ratingMap.put(a.getGarageId(), a));
        Double systemAvgStars = ratingRepository.getSystemWideAverageGarageRating();
        double defaultStars = (systemAvgStars != null && systemAvgStars > 0.0)
                ? BigDecimal.valueOf(systemAvgStars).setScale(1, RoundingMode.HALF_UP).doubleValue()
                : 4.5;

        // C. Tỷ lệ chấp nhận lời mời 30 ngày qua (Acceptance Rate)
        Map<Long, Double> acceptRateMap = new HashMap<>();
        List<Object[]> acceptRows = dispatchOfferRepository.computeAcceptanceRateBatch(garageIds, thirtyDaysAgo);
        for (Object[] row : acceptRows) {
            if (row != null && row.length >= 3 && row[0] != null && row[1] != null && row[2] != null) {
                long total = ((Number) row[1]).longValue();
                long accepted = ((Number) row[2]).longValue();
                double rate = total > 0 ? ((double) accepted / (double) total) : 1.0;
                acceptRateMap.put(((Number) row[0]).longValue(), rate);
            }
        }

        // Cấu hình trọng số từ Admin
        DispatchConfig config = dispatchScoringService.getActiveConfig();

        // 2. Chấm điểm từng gara theo Weighted Sum Model (WSM) và chọn ứng viên có
        // Score cao nhất
        Garage best = null;
        double bestScore = -1.0;
        double bestRoadDist = 0.0;
        boolean bestHasOwnRating = false;
        long bestRatingCount = 0L;

        for (Garage g : eligibleGarages) {
            double roadDist = routingService.calculateRoadDistanceKm(g.getLat(), g.getLng(), req.getPickupLat(),
                    req.getPickupLng(), req.getVehicleType());

            long ordersToday = ordersTodayMap.getOrDefault(g.getId(), 0L);
            RatingRepository.GarageRatingAgg rAgg = ratingMap.get(g.getId());
            boolean hasOwnRating = rAgg != null && rAgg.getCnt() != null && rAgg.getCnt() > 0;
            Double avgStars = hasOwnRating ? rAgg.getAvgStars() : defaultStars;
            long ratingCount = (hasOwnRating && rAgg.getCnt() != null) ? rAgg.getCnt() : 0L;
            Double acceptRate = acceptRateMap.getOrDefault(g.getId(), 1.0);

            double score = dispatchScoringService.calculateScore(g, roadDist, req.getSearchRadiusKm(), ordersToday,
                    avgStars, acceptRate, config);

            log.info(
                    "Điều phối đơn #{}: Gara #{} '{}' | Cự ly={}km | Đơn hôm nay={} | Sao={} | Tỷ lệ nhận={}% => ĐIỂM={}/100",
                    req.getCode(), g.getId(), g.getName(), roadDist, ordersToday,
                    hasOwnRating ? String.format("%.1f★ (%d đánh giá)", avgStars, ratingCount)
                            : String.format("NEW(tb:%.1f★)", defaultStars),
                    Math.round(acceptRate * 100), score);

            boolean isBetter = false;
            if (score > bestScore) {
                isBetter = true;
            } else if (Math.abs(score - bestScore) < 0.01) {
                if (hasOwnRating && !bestHasOwnRating) {
                    isBetter = true;
                } else if (hasOwnRating == bestHasOwnRating) {
                    if (hasOwnRating && ratingCount != bestRatingCount) {
                        isBetter = ratingCount > bestRatingCount;
                    } else {
                        isBetter = roadDist < bestRoadDist;
                    }
                }
            }

            if (isBetter) {
                best = g;
                bestScore = score;
                bestRoadDist = roadDist;
                bestHasOwnRating = hasOwnRating;
                bestRatingCount = ratingCount;
            }
        }
        if (best == null)
            return false;

        log.info(">> ĐÃ CHỌN GARA CHIẾN THẮNG: #{} '{}' với điểm cao nhất: {}/100 (cự ly đường bộ: {}km, đánh giá: {})",
                best.getId(), best.getName(), bestScore, bestRoadDist,
                bestHasOwnRating ? String.format("%d đánh giá thật", bestRatingCount) : "Điểm sao mặc định (Gara mới)");

        DispatchOffer offer = new DispatchOffer();
        offer.setRequest(req);
        offer.setGarage(best);
        offer.setRank((short) (alreadyOffered.size() + 1));
        offer.setDistanceKm(BigDecimal.valueOf(bestRoadDist).setScale(2, RoundingMode.HALF_UP));
        offer.setEtaMinutes((short) Math.max(5, Math.round(bestRoadDist * 3)));
        long quotedFee = pricingConfigService.calculateRescueFee(req.getVehicleType(), bestRoadDist, now);
        offer.setQuotedFee(quotedFee);
        offer.setQuotedTowingFee(0L);
        offer.setEstimatedObligation(0L);
        offer.setStatus(OfferStatus.SENT);
        offer.setSentAt(now);
        offer.setExpiresAt(now.plusSeconds(OFFER_TTL_SECONDS));
        offer.setDispatchScore(bestScore);
        dispatchOfferRepository.save(offer);

        req.setDispatchDistanceKm(BigDecimal.valueOf(bestRoadDist).setScale(2, RoundingMode.HALF_UP));
        req.setRescueFee(quotedFee);
        req.setTotalAmount(quotedFee);

        if (Boolean.TRUE.equals(best.getAutoAccept())) {
            acceptOffer(req, best, offer, null, ActorType.SYSTEM,
                    "Gara " + best.getName() + " tự động nhận yêu cầu (Điểm điều phối: " + bestScore + "/100)");
        } else {
            rescueNotifier.offerSent(req, best, offer.getDistanceKm());
        }

        return true;
    }

    // ─────────────────────────── Background Scheduler: Xử lý hết hạn 90s
    // ───────────────────────────

    @Scheduled(fixedDelay = 5000)
    @Transactional
    public void processExpiredDispatchOffers() {
        OffsetDateTime now = OffsetDateTime.now();
        List<DispatchOffer> expiredOffers = dispatchOfferRepository.findExpiredOffers(OfferStatus.SENT, now);
        if (expiredOffers.isEmpty()) {
            return;
        }

        for (DispatchOffer offer : expiredOffers) {
            try {
                handleOfferExpiration(offer, now);
            } catch (Exception e) {
                log.error("Lỗi khi xử lý hết hạn offer id={}: {}", offer.getId(), e.getMessage(), e);
            }
        }
    }

    @Transactional
    public void handleOfferExpiration(DispatchOffer offer, OffsetDateTime now) {
        if (offer.getStatus() != OfferStatus.SENT) {
            return;
        }

        offer.setStatus(OfferStatus.TIMEOUT);
        offer.setRespondedAt(now);
        dispatchOfferRepository.save(offer);

        RescueRequest req = offer.getRequest();
        if (req == null
                || (req.getStatus() != RescueStatus.PENDING_GARAGE && req.getStatus() != RescueStatus.SEARCHING)) {
            return;
        }

        // 1. Trường hợp khách chọn đích danh 1 gara (req.getGarage() != null)
        if (req.getGarage() != null) {
            req.setStatus(RescueStatus.DECLINED);
            refundDepositToCustomerWalletIfApplicable(req);
            rescueRequestRepository.save(req);

            String garageName = offer.getGarage() != null ? offer.getGarage().getName() : req.getGarage().getName();
            recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.DECLINED, null, ActorType.SYSTEM,
                    "Hết thời gian chờ gara " + garageName + " phản hồi (90s) - Coi như gara từ chối");

            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.SYSTEM_WARNING,
                    "Gara đã không phản hồi",
                    "Gara " + garageName
                            + " không phản hồi sau 90 giây. Bạn có thể chọn gara khác hoặc chuyển sang cứu hộ khẩn cấp.",
                    "RESCUE_REQUEST",
                    req.getId());
            log.info("Yêu cầu {} chuyển sang DECLINED do gara {} không nhận sau 90s", req.getCode(), garageName);
            return;
        }

        // 2. Trường hợp cứu hộ khẩn cấp (điều phối tuần tự)
        String prevGarageName = offer.getGarage() != null ? offer.getGarage().getName() : "Gara";
        recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.PENDING_GARAGE, null, ActorType.SYSTEM,
                prevGarageName + " không phản hồi sau 90s — đang chuyển sang gara kế tiếp");

        boolean sent = dispatchNextGarage(req);
        if (!sent) {
            req.setStatus(RescueStatus.NO_GARAGE_FOUND);
            refundDepositToCustomerWalletIfApplicable(req);
            rescueRequestRepository.save(req);
            recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.NO_GARAGE_FOUND, null, ActorType.SYSTEM,
                    "Không tìm thấy gara nào nhận đơn trong bán kính tối đa " + MAX_RADIUS_KM
                            + "km sau khi hết hạn 90s");
            rescueNotifier.noGarageFound(req, null);
            log.info("Yêu cầu khẩn cấp {} chuyển sang NO_GARAGE_FOUND do không còn gara nhận (quá bán kính {}km)",
                    req.getCode(), MAX_RADIUS_KM);
        } else {
            if (req.getStatus() != RescueStatus.ACCEPTED) {
                req.setStatus(RescueStatus.PENDING_GARAGE);
                rescueRequestRepository.save(req);
                log.info("Yêu cầu khẩn cấp {} đã chuyển tiếp sang gara tiếp theo sau khi offer {} hết hạn 90s",
                        req.getCode(), offer.getId());
            }
        }
    }

    private void checkAndExpireRequestIfTimeout(RescueRequest req) {
        if (req == null
                || (req.getStatus() != RescueStatus.PENDING_GARAGE && req.getStatus() != RescueStatus.SEARCHING)) {
            return;
        }

        OffsetDateTime now = OffsetDateTime.now();
        List<DispatchOffer> offers = dispatchOfferRepository.findByRequest(req);
        for (DispatchOffer offer : offers) {
            if (offer.getStatus() == OfferStatus.SENT && offer.getExpiresAt() != null
                    && offer.getExpiresAt().isBefore(now)) {
                handleOfferExpiration(offer, now);
            }
        }
    }

    // ─────────────────────────── Khách huỷ ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse cancelByCustomer(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (!req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền huỷ yêu cầu này");
        }
        RescueStatus from = req.getStatus();
        boolean cancellable = from == RescueStatus.DRAFT
                || from == RescueStatus.SEARCHING
                || from == RescueStatus.PENDING_GARAGE
                || from == RescueStatus.ACCEPTED
                || from == RescueStatus.ASSIGNED
                || from == RescueStatus.EN_ROUTE;
        if (!cancellable) {
            if (from == RescueStatus.ARRIVED || from == RescueStatus.DIAGNOSED
                    || from == RescueStatus.REPAIRING_ONSITE || from == RescueStatus.TOWING
                    || from == RescueStatus.TOW_TO_GARAGE || from == RescueStatus.COMPLETED
                    || from == RescueStatus.AWAITING_PAYMENT || from == RescueStatus.PAID) {
                throw new BadRequestException(
                        "Kỹ thuật viên đã có mặt tại hiện trường. Quý khách không thể tự huỷ đơn lúc này.");
            }
            throw new BadRequestException("Đơn không ở trạng thái có thể huỷ");
        }

        // Giải phóng nhân viên và xe cứu hộ an toàn nếu đã gán / đang di chuyển
        releaseStaffAndVehicleIfIdle(req);
        if (req.getStaff() != null && req.getStaff().getUser() != null) {
            try {
                notificationService.createNotification(
                        req.getStaff().getUser(),
                        NotificationType.ORDER_CANCELLED,
                        "Đơn cứu hộ đã bị huỷ #" + req.getCode(),
                        "Khách hàng đã huỷ yêu cầu cứu hộ #" + req.getCode()
                                + ". Bạn đã được giải phóng trạng thái làm việc.",
                        "RESCUE_REQUEST",
                        req.getId());
            } catch (Exception ignored) {
            }
        }

        OffsetDateTime now = OffsetDateTime.now();
        long minutesEnRoute = 0L;

        boolean hasDepositPaid = Boolean.TRUE.equals(req.getDepositRequired()) && "PAID".equals(req.getDepositStatus());
        boolean hasGarageOrStaff = req.getGarage() != null
                && (req.getStaff() != null || from == RescueStatus.ASSIGNED || from == RescueStatus.EN_ROUTE || from == RescueStatus.ACCEPTED);

        if (from == RescueStatus.EN_ROUTE && req.getGarage() != null && !hasDepositPaid) {
            Garage g = req.getGarage();
            OffsetDateTime enRouteAt = req.getEnRouteAt();
            minutesEnRoute = enRouteAt != null ? java.time.Duration.between(enRouteAt, now).toMinutes() : 0L;

            if (minutesEnRoute < 3) {
                req.setGasCompensationAmount(0L);
                req.setGasCompensationStatus("UNDER_TIME_LIMIT");

                if (g.getOwner() != null) {
                    try {
                        notificationService.createNotification(
                                g.getOwner(),
                                NotificationType.ORDER_CANCELLED,
                                "Khách huỷ đơn #" + req.getCode(),
                                "Khách hàng đã huỷ đơn trong vòng "
                                        + (minutesEnRoute > 0 ? minutesEnRoute + " phút" : "ít phút")
                                        + " đầu thợ chuẩn bị xuất phát. Cuốc này chưa đủ điều kiện bồi hoàn xăng xe (dưới 3 phút) và không tính vào hạn ngạch hỗ trợ tháng của Gara.",
                                "RESCUE_REQUEST",
                                req.getId());
                    } catch (Exception ignored) {
                    }
                }
            } else {
                OffsetDateTime startOfMonth = now.withDayOfMonth(1).withHour(0).withMinute(0).withSecond(0).withNano(0);
                long autoCompCount = rescueRequestRepository.countAutoCompensationsThisMonth(g, startOfMonth);

                if (autoCompCount < 2) {
                    double compRate = 0.30;
                    if (req.getVehicleType() != null) {
                        RescuePricingConfig cfg = rescuePricingConfigRepository
                                .findByVehicleTypeAndIsDeletedFalse(req.getVehicleType()).orElse(null);
                        if (cfg != null && cfg.getCancelCompensationRate() != null) {
                            compRate = cfg.getCancelCompensationRate();
                        }
                    }
                    long baseFee = req.getRescueFee() != null && req.getRescueFee() > 0 ? req.getRescueFee()
                            : (req.getTotalAmount() != null && req.getTotalAmount() > 0 ? req.getTotalAmount()
                                    : 50000L);
                    long compensationAmount = Math.round(baseFee * compRate);

                    long currentCash = g.getCashBalance() != null ? g.getCashBalance() : 0L;
                    long newCash = currentCash + compensationAmount;
                    g.setCashBalance(newCash);
                    garageRepository.save(g);

                    WalletTransaction wt = new WalletTransaction();
                    wt.setGarage(g);
                    wt.setWalletType(WalletType.CASH);
                    wt.setType(WalletTxnType.COMPENSATION);
                    wt.setAmount(compensationAmount);
                    wt.setBalanceAfter(newCash);
                    wt.setRefType("RESCUE_REQUEST");
                    wt.setRefId(req.getId());
                    wt.setDescription("Hệ thống tự động hỗ trợ xăng xe do khách huỷ đơn #" + req.getCode() + " sau "
                            + minutesEnRoute + " phút di chuyển (Lượt " + (autoCompCount + 1) + "/2 trong tháng)");
                    walletTransactionRepository.save(wt);

                    SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                            .orElseGet(() -> {
                                SystemWallet sw = new SystemWallet();
                                sw.setBalance(0L);
                                sw.setTotalCommissionCollected(0L);
                                return systemWalletRepository.save(sw);
                            });
                    sysWallet.setBalance(sysWallet.getBalance() - compensationAmount);
                    systemWalletRepository.save(sysWallet);

                    WalletTransaction sysTxn = new WalletTransaction();
                    sysTxn.setGarage(g);
                    sysTxn.setWalletType(WalletType.SYSTEM);
                    sysTxn.setType(WalletTxnType.COMPENSATION);
                    sysTxn.setAmount(-compensationAmount);
                    sysTxn.setBalanceAfter(sysWallet.getBalance());
                    sysTxn.setRefType("RESCUE_REQUEST");
                    sysTxn.setRefId(req.getId());
                    sysTxn.setDescription("Trích từ Ví tổng Hệ Thống bồi hoàn xăng xe đơn #" + req.getCode()
                            + " (Khách huỷ giữa đường)");
                    walletTransactionRepository.save(sysTxn);

                    req.setGasCompensationAmount(compensationAmount);
                    req.setGasCompensationStatus("AUTO_CREDITED");

                    if (g.getOwner() != null) {
                        try {
                            notificationService.createNotification(
                                    g.getOwner(),
                                    NotificationType.PAYMENT_RECEIVED,
                                    "Hỗ trợ tiền xăng đơn #" + req.getCode(),
                                    "Khách hàng đã huỷ đơn sau khi thợ di chuyển " + minutesEnRoute
                                            + " phút. Hệ thống đã tự động cộng "
                                            + String.format("%,d", compensationAmount)
                                            + "đ tiền xăng xe vào ví tiền mặt (Lượt " + (autoCompCount + 1)
                                            + "/2 trong tháng).",
                                    "RESCUE_REQUEST",
                                    req.getId());
                        } catch (Exception ignored) {
                        }
                    }

                    try {
                        for (User admin : userRepository.findByRole(UserRole.ADMIN)) {
                            notificationService.createNotification(
                                    admin,
                                    NotificationType.SYSTEM_WARNING,
                                    "Trích ví bồi hoàn xăng đơn #" + req.getCode(),
                                    "Hệ thống đã tự động trích " + String.format("%,d", compensationAmount)
                                            + "đ từ Ví tổng Hệ Thống bồi hoàn xăng xe cho Gara "
                                            + (g.getName() != null ? g.getName() : "") + " do khách huỷ đơn #"
                                            + req.getCode() + " giữa đường.",
                                    "FINANCE",
                                    req.getId());
                        }
                    } catch (Exception ignored) {
                    }
                } else {
                    req.setGasCompensationAmount(0L);
                    req.setGasCompensationStatus("QUOTA_EXCEEDED");

                    if (g.getOwner() != null) {
                        try {
                            notificationService.createNotification(
                                    g.getOwner(),
                                    NotificationType.ORDER_CANCELLED,
                                    "Khách huỷ đơn #" + req.getCode(),
                                    "Khách hàng đã huỷ đơn sau khi thợ di chuyển " + minutesEnRoute
                                            + " phút. Do Gara đã sử dụng hết hạn mức 2 lần hỗ trợ tự động trong tháng, cuốc này không được tự động bồi hoàn. Nếu thợ đã di chuyển quãng đường xa, bạn có thể gửi khiếu nại để Ban Quản Trị xem xét.",
                                    "RESCUE_REQUEST",
                                    req.getId());
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
        }

        Map<Long, User> ownersToNotify = new LinkedHashMap<>();
        if (req.getGarage() != null && req.getGarage().getOwner() != null) {
            ownersToNotify.put(req.getGarage().getOwner().getId(), req.getGarage().getOwner());
        }

        for (DispatchOffer o : dispatchOfferRepository.findByRequest(req)) {
            if (o.getStatus() == OfferStatus.SENT) {
                User owner = o.getGarage().getOwner();
                if (owner != null)
                    ownersToNotify.putIfAbsent(owner.getId(), owner);
                o.setStatus(OfferStatus.SKIPPED);
                o.setRespondedAt(now);
                dispatchOfferRepository.save(o);
            }
        }

        req.setStatus(RescueStatus.CANCELLED);
        req.setCancelledBy(CancelledBy.CUSTOMER);
        req.setCancelledAt(now);
        clearCustomerLocation(req);

        // Xử lý tiền cọc khi khách hủy đơn:
        // - Nếu hủy TRƯỚC khi Gara xác nhận (DRAFT / SEARCHING / PENDING_GARAGE) -> Bảo
        // lưu 50.000đ vào tài khoản khách để dùng cho lần cứu hộ tiếp theo.
        // - Nếu hủy SAU khi Gara đã nhận đơn và gán nhân viên -> 50.000đ từ Admin hệ thống chuyển qua cho Gara đã nhận đơn.
        if (from == RescueStatus.DRAFT || from == RescueStatus.SEARCHING || from == RescueStatus.PENDING_GARAGE) {
            refundDepositToCustomerWalletIfApplicable(req);
        } else if (hasDepositPaid && hasGarageOrStaff) {
            transferDepositCompensationToGarage(req);
        } else if (hasDepositPaid) {
            req.setDepositStatus("FORFEITED_TO_SYSTEM");
        }
        rescueRequestRepository.save(req);

        try {
            inventoryService.releaseOrReturnStockForOrder(req, customer, "Khách hàng huỷ yêu cầu cứu hộ");
        } catch (Exception e) {
            log.warn("Lỗi giải phóng kho khi khách huỷ đơn #{}: {}", req.getId(), e.getMessage());
        }

        String cancelHistNote = "Khách huỷ yêu cầu";
        if (from == RescueStatus.EN_ROUTE) {
            cancelHistNote += " (sau khi thợ xuất phát " + (minutesEnRoute > 0 ? minutesEnRoute + " phút" : "ít phút")
                    + ")";
        }
        recordHistory(req, from, RescueStatus.CANCELLED, customer, ActorType.CUSTOMER, cancelHistNote);
        rescueNotifier.cancelledByCustomer(req, customer, ownersToNotify.values());

        try {
            if (from == RescueStatus.EN_ROUTE) {
                if (minutesEnRoute < 3) {
                    notificationService.createNotification(
                            customer,
                            NotificationType.ORDER_CANCELLED,
                            "Huỷ yêu cầu cứu hộ #" + req.getCode(),
                            "Bạn đã huỷ yêu cầu thành công trong thời gian chuẩn bị xuất phát của kỹ thuật viên (dưới 3 phút).",
                            "RESCUE_REQUEST",
                            req.getId());
                } else {
                    notificationService.createNotification(
                            customer,
                            NotificationType.ORDER_CANCELLED,
                            "Huỷ yêu cầu cứu hộ #" + req.getCode(),
                            "Bạn đã huỷ yêu cầu sau khi kỹ thuật viên đã di chuyển " + minutesEnRoute
                                    + " phút. Yêu cầu huỷ đã được ghi nhận đối soát.",
                            "RESCUE_REQUEST",
                            req.getId());
                }
            }
        } catch (Exception ignored) {
        }

        log.info("Rescue request {} cancelled by customer {}", req.getCode(), customer.getId());
        return toResponse(req);
    }

    // ─────────────────────────── Thợ/Gara Báo bom đơn (Luồng 2 - Yêu cầu chờ >=
    // 10p, Admin duyệt) ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse reportBomDon(User actor, Long requestId, ReportBomDonRequest reportReq) {
        RescueRequest req = requireRequest(requestId);

        boolean isAssignedStaff = req.getStaff() != null && req.getStaff().getUser() != null
                && req.getStaff().getUser().getId().equals(actor.getId());
        boolean isGarageOwner = req.getGarage() != null && req.getGarage().getOwner() != null
                && req.getGarage().getOwner().getId().equals(actor.getId());
        if (!isAssignedStaff && !isGarageOwner && actor.getRole() != UserRole.ADMIN) {
            throw new UnauthorizedException("Bạn không có quyền báo bom đơn cho yêu cầu này");
        }

        RescueStatus from = req.getStatus();
        if (from != RescueStatus.ARRIVED && from != RescueStatus.EN_ROUTE) {
            throw new BadRequestException(
                    "Chỉ có thể báo bom đơn khi thợ đang di chuyển hoặc đã có mặt tại hiện trường");
        }

        OffsetDateTime now = OffsetDateTime.now();
        int waitingMinutes = 0;
        if (req.getArrivedAt() != null) {
            long minutes = java.time.Duration.between(req.getArrivedAt(), now).toMinutes();
            waitingMinutes = (int) Math.max(0, minutes);
            if (from == RescueStatus.ARRIVED && waitingMinutes < 10) {
                throw new BadRequestException(
                        "Vui lòng kiên nhẫn chờ khách và liên hệ tối thiểu 10 phút tại hiện trường (Hiện mới chờ "
                                + waitingMinutes + " phút).");
            }
        }

        double compRate = 0.30;
        if (req.getVehicleType() != null) {
            RescuePricingConfig cfg = rescuePricingConfigRepository
                    .findByVehicleTypeAndIsDeletedFalse(req.getVehicleType()).orElse(null);
            if (cfg != null && cfg.getCancelCompensationRate() != null) {
                compRate = cfg.getCancelCompensationRate();
            }
        }
        long baseFee = req.getRescueFee() != null && req.getRescueFee() > 0 ? req.getRescueFee()
                : (req.getTotalAmount() != null && req.getTotalAmount() > 0 ? req.getTotalAmount() : 50000L);
        long suggestedCompAmount = Math.round(baseFee * compRate);

        req.setStatus(RescueStatus.CANCELLED);
        req.setCancelledBy(CancelledBy.GARAGE);
        req.setCancelledAt(now);
        req.setCancelReason("Khách bom đơn: " + reportReq.getReason().trim());

        if (inventoryService != null) {
            try {
                inventoryService.releaseOrReturnStockForOrder(req, actor, "Kỹ thuật viên báo khách bom đơn");
            } catch (Exception e) {
                log.warn("Lỗi nhả kho khi báo khách bom đơn #{}: {}", req.getId(), e.getMessage());
            }
        }
        req.setBomReportedAt(now);
        req.setBomWaitingMinutes(waitingMinutes);
        req.setBomReason(reportReq.getReason().trim());
        req.setBomPhotoUrl(reportReq.getPhotoUrl());
        req.setGasCompensationStatus("PENDING_APPROVAL");
        req.setGasCompensationAmount(suggestedCompAmount);
        rescueRequestRepository.save(req);

        releaseStaffAndVehicleIfIdle(req);

        recordHistory(req, from, RescueStatus.CANCELLED, actor,
                actor.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Báo bom đơn: " + reportReq.getReason().trim() + " (Đã chờ " + waitingMinutes + " phút)");

        Complaint complaint = new Complaint();
        complaint.setRequest(req);
        complaint.setCreatedByUser(actor);
        complaint.setTargetType(ComplaintTargetType.CUSTOMER);
        complaint.setContent("Kỹ thuật viên báo khách bom đơn: " + reportReq.getReason().trim()
                + " (Thời gian chờ tại hiện trường: " + waitingMinutes + " phút)");
        complaint.setAttachmentUrl(reportReq.getPhotoUrl());
        complaint.setStatus(ComplaintStatus.OPEN);
        complaint.setSuggestedCompensationAmount(suggestedCompAmount);
        complaintRepository.save(complaint);

        if (req.getCustomer() != null) {
            try {
                notificationService.createNotification(
                        req.getCustomer(),
                        NotificationType.SYSTEM_WARNING,
                        "Cảnh báo vi phạm bom đơn #" + req.getCode(),
                        "Kỹ thuật viên đã báo bạn có hành vi bom đơn (không có mặt/không nghe máy sau " + waitingMinutes
                                + " phút chờ) cho yêu cầu #" + req.getCode()
                                + ". Vui lòng vào ứng dụng để phản hồi nếu có nhầm lẫn.",
                        "RESCUE_REQUEST",
                        req.getId());
            } catch (Exception ignored) {
            }
        }

        if (req.getGarage() != null && req.getGarage().getOwner() != null) {
            try {
                notificationService.createNotification(
                        req.getGarage().getOwner(),
                        NotificationType.SYSTEM_WARNING,
                        "Đã ghi nhận báo bom đơn #" + req.getCode(),
                        "Đơn #" + req.getCode() + " đã được báo bom (chờ " + waitingMinutes
                                + " phút). Đã gửi hồ sơ đề xuất bồi hoàn xăng xe "
                                + String.format("%,d", suggestedCompAmount) + "đ lên Ban quản trị xét duyệt.",
                        "RESCUE_REQUEST",
                        req.getId());
            } catch (Exception ignored) {
            }
        }

        try {
            for (User admin : userRepository.findByRole(UserRole.ADMIN)) {
                notificationService.createNotification(
                        admin,
                        NotificationType.SYSTEM_WARNING,
                        "Khiếu nại bom hàng đơn #" + req.getCode(),
                        "Gara " + (req.getGarage() != null ? req.getGarage().getName() : "")
                                + " đã gửi khiếu nại khách hàng bom đơn #" + req.getCode() + " (Đề xuất bồi hoàn xăng: "
                                + String.format("%,d", suggestedCompAmount) + "đ). Vui lòng kiểm tra và xét duyệt.",
                        "COMPLAINT",
                        complaint.getId());
            }
        } catch (Exception ignored) {
        }

        log.info("Rescue request {} reported as BOM_DON by {} (waiting {} mins)", req.getCode(), actor.getId(),
                waitingMinutes);
        return toResponse(req);
    }

    // ─────────────────────────── Khách hàng gửi giải trình phản hồi cáo buộc bom
    // đơn ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse customerCounterBom(User customer, Long requestId,
            CustomerCounterBomRequest counterReq) {
        RescueRequest rescueReq = requireRequest(requestId);
        if (!rescueReq.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền phản hồi cho yêu cầu này");
        }

        rescueReq.setCustomerCounterExplanation(counterReq.getExplanation().trim());
        if (counterReq.getAttachmentUrl() != null && !counterReq.getAttachmentUrl().isBlank()) {
            rescueReq.setCustomerCounterPhotoUrl(counterReq.getAttachmentUrl().trim());
        }
        rescueRequestRepository.save(rescueReq);

        List<Complaint> complaints = complaintRepository.findByRequestIdOrderByCreatedAtDesc(requestId);
        if (!complaints.isEmpty()) {
            Complaint complaint = complaints.get(0);
            complaint.setCustomerCounterExplanation(counterReq.getExplanation().trim());
            if (counterReq.getAttachmentUrl() != null && !counterReq.getAttachmentUrl().isBlank()) {
                complaint.setCustomerCounterAttachmentUrl(counterReq.getAttachmentUrl().trim());
            }
            complaint.setCustomerCounteredAt(OffsetDateTime.now());
            complaintRepository.save(complaint);
        }

        if (rescueReq.getGarage() != null && rescueReq.getGarage().getOwner() != null) {
            try {
                notificationService.createNotification(
                        rescueReq.getGarage().getOwner(),
                        NotificationType.SYSTEM_WARNING,
                        "Khách hàng đã giải trình đơn #" + rescueReq.getCode(),
                        "Khách hàng đã gửi phản hồi giải trình cho vụ việc báo bom đơn #" + rescueReq.getCode(),
                        "RESCUE_REQUEST",
                        rescueReq.getId());
            } catch (Exception ignored) {
            }
        }

        log.info("Customer {} countered bom report on request {}", customer.getId(), rescueReq.getCode());
        return toResponse(rescueReq);
    }

    // ─────────────────────────── Gara nhận + gán nhân viên
    // ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse garageAccept(User garageOwner, Long requestId) {
        Garage garage = requireGarage(garageOwner);
        RescueRequest req = requireRequest(requestId);

        if (req.getStatus() != RescueStatus.PENDING_GARAGE) {
            throw new BadRequestException("Yêu cầu không còn ở trạng thái chờ nhận");
        }
        DispatchOffer offer = dispatchOfferRepository.findByRequestAndGarage(req, garage)
                .orElseThrow(() -> new BadRequestException("Gara của bạn không có lời mời cho yêu cầu này"));
        if (offer.getStatus() != OfferStatus.SENT) {
            throw new BadRequestException("Lời mời đã hết hiệu lực hoặc đã được xử lý");
        }
        if (offer.getExpiresAt() != null && offer.getExpiresAt().isBefore(OffsetDateTime.now())) {
            handleOfferExpiration(offer, OffsetDateTime.now());
            throw new BadRequestException("Lời mời đã hết thời gian phản hồi (quá 90 giây)");
        }

        long creditBalance = garage.getCreditBalance() != null ? garage.getCreditBalance() : 0L;
        if (creditBalance < MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) {
            throw new BadRequestException("Số dư ví tín dụng của bạn hiện tại là " + formatVnd(creditBalance) +
                    ", không đủ điều kiện tối thiểu " + formatVnd(MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) +
                    " để nhận đơn cứu hộ. Vui lòng nạp thêm tiền vào ví.");
        }

        long freeStaffCount = garageStaffRepository.countByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(garage,
                WorkStatus.FREE);
        if (freeStaffCount <= 0) {
            throw new BadRequestException(
                    "Gara hiện không có nhân viên nào đang sẵn sàng (trạng thái rảnh) để nhận đơn");
        }

        List<RescueVehicle> freeVehicles = rescueVehicleRepository
                .findByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(garage, WorkStatus.FREE);
        if (freeVehicles.isEmpty()) {
            throw new BadRequestException(
                    "Gara hiện không có xe cứu hộ nào đang sẵn sàng (trạng thái rảnh) để nhận đơn");
        }

        boolean hasMatchingVehicle = freeVehicles.stream()
                .anyMatch(v -> capabilityMatches(v.getCapability(), req.getVehicleType()));
        if (!hasMatchingVehicle) {
            String vehicleTypeName = req.getVehicleType() == VehicleType.CAR ? "Ô tô" : "Xe máy";
            throw new BadRequestException("Gara không có xe cứu hộ phù hợp với loại phương tiện (" + vehicleTypeName
                    + ") đang sẵn sàng để nhận đơn");
        }

        acceptOffer(req, garage, offer, garageOwner, ActorType.GARAGE_OWNER,
                "Gara " + garage.getName() + " đã nhận yêu cầu");
        return toResponse(req);
    }

    private void acceptOffer(RescueRequest req, Garage garage, DispatchOffer offer,
            User actor, ActorType actorType, String note) {
        long creditBalance = garage.getCreditBalance() != null ? garage.getCreditBalance() : 0L;
        if (creditBalance < MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) {
            throw new BadRequestException("Số dư ví tín dụng của Gara không đủ " +
                    formatVnd(MIN_CREDIT_BALANCE_TO_RECEIVE_ORDERS) + " để nhận đơn");
        }

        long freeStaffCount = garageStaffRepository.countByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(garage,
                WorkStatus.FREE);
        if (freeStaffCount <= 0) {
            throw new BadRequestException("Gara hiện không có nhân viên nào đang sẵn sàng để nhận đơn");
        }
        List<RescueVehicle> freeVehicles = rescueVehicleRepository
                .findByGarageAndIsDeletedFalseAndIsActiveTrueAndStatus(garage, WorkStatus.FREE);
        if (freeVehicles.isEmpty()) {
            throw new BadRequestException("Gara hiện không có xe cứu hộ nào đang sẵn sàng để nhận đơn");
        }
        boolean hasMatchingVehicle = freeVehicles.stream()
                .anyMatch(v -> capabilityMatches(v.getCapability(), req.getVehicleType()));
        if (!hasMatchingVehicle) {
            String vehicleTypeName = req.getVehicleType() == VehicleType.CAR ? "Ô tô" : "Xe máy";
            throw new BadRequestException("Gara không có xe cứu hộ phù hợp (" + vehicleTypeName + ") đang sẵn sàng");
        }

        RescueStatus from = req.getStatus();
        req.setGarage(garage);
        req.setStatus(RescueStatus.ACCEPTED);
        req.setDispatchDistanceKm(offer.getDistanceKm());
        req.setRescueFee(offer.getQuotedFee());
        req.setQuotedTowingFee(offer.getQuotedTowingFee());
        req.setTowingFee(0L);
        req.setServiceFee(0L);
        long initialTotal = offer.getQuotedFee() != null ? offer.getQuotedFee() : 0L;
        req.setTotalAmount(initialTotal);

        if (garage.getCommissionRate() != null) {
            req.setCommissionRate(garage.getCommissionRate().movePointLeft(2));
            req.setCommissionAmount(Math.round(initialTotal * req.getCommissionRate().doubleValue()));
        }
        rescueRequestRepository.save(req);

        OffsetDateTime now = OffsetDateTime.now();
        offer.setStatus(OfferStatus.ACCEPTED);
        offer.setRespondedAt(now);
        dispatchOfferRepository.save(offer);

        for (DispatchOffer other : dispatchOfferRepository.findByRequest(req)) {
            if (!other.getId().equals(offer.getId()) && other.getStatus() == OfferStatus.SENT) {
                other.setStatus(OfferStatus.SKIPPED);
                other.setRespondedAt(now);
                dispatchOfferRepository.save(other);
            }
        }

        recordHistory(req, from, RescueStatus.ACCEPTED, actor, actorType, note);
        rescueNotifier.garageAccepted(req, actor, actorType == ActorType.SYSTEM);
    }

    @Override
    @Transactional
    public RescueRequestResponse garageDecline(User garageOwner, Long requestId) {
        Garage garage = requireGarage(garageOwner);
        RescueRequest req = requireRequest(requestId);

        if (req.getStatus() != RescueStatus.PENDING_GARAGE) {
            throw new BadRequestException("Yêu cầu không còn ở trạng thái chờ nhận");
        }
        DispatchOffer offer = dispatchOfferRepository.findByRequestAndGarage(req, garage)
                .orElseThrow(() -> new BadRequestException("Gara của bạn không có lời mời cho yêu cầu này"));

        OffsetDateTime now = OffsetDateTime.now();
        offer.setStatus(OfferStatus.REJECTED);
        offer.setRespondedAt(now);
        dispatchOfferRepository.save(offer);

        if (req.getGarage() != null) {
            req.setStatus(RescueStatus.DECLINED);
            refundDepositToCustomerWalletIfApplicable(req);
            rescueRequestRepository.save(req);

            recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.DECLINED, garageOwner,
                    ActorType.GARAGE_OWNER,
                    "Gara " + garage.getName() + " từ chối tiếp nhận yêu cầu cứu hộ");
            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.SYSTEM_WARNING,
                    "Gara đã từ chối yêu cầu",
                    "Gara " + garage.getName() + " không thể nhận yêu cầu " + req.getCode()
                            + " lúc này. Bạn có thể chọn gara khác hoặc gửi cứu hộ khẩn cấp.",
                    "RESCUE_REQUEST",
                    req.getId());
            return toResponse(req);
        }

        boolean sent = dispatchNextGarage(req);
        if (!sent) {
            req.setStatus(RescueStatus.NO_GARAGE_FOUND);
            refundDepositToCustomerWalletIfApplicable(req);
            rescueRequestRepository.save(req);
            recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.NO_GARAGE_FOUND, garageOwner,
                    ActorType.GARAGE_OWNER,
                    "Gara " + garage.getName() + " từ chối — không còn gara nào trong bán kính tối đa "
                            + MAX_RADIUS_KM + "km");
            rescueNotifier.noGarageFound(req, garageOwner);
        } else if (req.getStatus() != RescueStatus.ACCEPTED) {
            rescueRequestRepository.save(req);
            recordHistory(req, RescueStatus.PENDING_GARAGE, RescueStatus.PENDING_GARAGE, garageOwner,
                    ActorType.GARAGE_OWNER,
                    "Gara " + garage.getName() + " từ chối — đã chuyển sang gara kế tiếp (bán kính "
                            + req.getSearchRadiusKm() + "km)");
        }
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse assignStaff(User garageOwner, Long requestId, AssignStaffRequest dto) {
        Garage garage = requireGarage(garageOwner);
        RescueRequest req = requireRequest(requestId);

        if (req.getGarage() == null || !req.getGarage().getId().equals(garage.getId())) {
            throw new BadRequestException("Yêu cầu không thuộc gara của bạn");
        }
        if (req.getStatus() != RescueStatus.ACCEPTED) {
            throw new BadRequestException("Chỉ gán nhân viên khi yêu cầu đã được nhận");
        }

        GarageStaff staff = garageStaffRepository.findByIdAndGarage(dto.getStaffId(), garage)
                .orElseThrow(() -> new BadRequestException("Không tìm thấy nhân viên thuộc gara"));
        RescueVehicle vehicle = rescueVehicleRepository.findByIdAndGarage(dto.getRescueVehicleId(), garage)
                .orElseThrow(() -> new BadRequestException("Không tìm thấy xe cứu hộ thuộc gara"));

        if (staff.getStatus() == WorkStatus.BUSY
                || rescueRequestRepository.existsFieldBusyOrderForStaff(staff, null)) {
            throw new BadRequestException("Nhân viên đang thực hiện hoặc chờ thanh toán đơn khác, vui lòng chọn nhân viên khác");
        }
        if (Boolean.FALSE.equals(staff.getIsActive())) {
            throw new BadRequestException("Nhân viên không còn hoạt động");
        }
        if (vehicle.getStatus() == WorkStatus.BUSY
                || rescueRequestRepository.existsFieldBusyOrderForVehicle(vehicle, null)) {
            throw new BadRequestException("Xe cứu hộ đang bận hoặc chờ thanh toán đơn khác, vui lòng chọn xe khác");
        }

        req.setStaff(staff);
        req.setRescueVehicle(vehicle);
        req.setStatus(RescueStatus.ASSIGNED);
        staff.setStatus(WorkStatus.BUSY);
        vehicle.setStatus(WorkStatus.BUSY);
        garageStaffRepository.save(staff);
        rescueVehicleRepository.save(vehicle);
        rescueRequestRepository.save(req);

        recordHistory(req, RescueStatus.ACCEPTED, RescueStatus.ASSIGNED, garageOwner, ActorType.GARAGE_OWNER,
                "Gán nhân viên " + staff.getUser().getFullName() + " · xe " + vehicle.getLicensePlate());
        rescueNotifier.staffAssigned(req, garageOwner);
        return toResponse(req);
    }

    // ─────────────────────────── Tuần tự trạng thái ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse advanceStatus(User actor, Long requestId, RescueStatus target) {
        RescueRequest req = requireRequest(requestId);
        RescueStatus from = req.getStatus();

        // Kiểm quyền trước mọi nhánh, kể cả trạng thái trùng — nếu không người lạ gửi đúng trạng thái hiện tại vẫn đọc
        // được đơn (tên + SĐT khách). Khách duyệt báo giá qua /accept-quote, /decline-quote, không đi qua /status.
        assertGarageSideAccess(actor, req);

        if (from == target) {
            return toResponseFor(actor, req);
        }

        boolean ok = (from == RescueStatus.ASSIGNED && target == RescueStatus.EN_ROUTE)
                || (from == RescueStatus.ACCEPTED && target == RescueStatus.EN_ROUTE)
                || (from == RescueStatus.EN_ROUTE && target == RescueStatus.ARRIVED)
                || (from == RescueStatus.ARRIVED && target == RescueStatus.DIAGNOSED)
                || (from == RescueStatus.ARRIVED && target == RescueStatus.REPAIRING_ONSITE)
                || (from == RescueStatus.ARRIVED && target == RescueStatus.COMPLETED)
                || (from == RescueStatus.DIAGNOSED && target == RescueStatus.REPAIRING_ONSITE)
                || (from == RescueStatus.DIAGNOSED && target == RescueStatus.TOWING)
                || (from == RescueStatus.DIAGNOSED && target == RescueStatus.TOW_TO_GARAGE)
                || (from == RescueStatus.DIAGNOSED && target == RescueStatus.COMPLETED)
                || (from == RescueStatus.TOWING && target == RescueStatus.TOW_TO_GARAGE)
                || (from == RescueStatus.TOWING && target == RescueStatus.COMPLETED)
                || (from == RescueStatus.REPAIRING_ONSITE && target == RescueStatus.TOW_TO_GARAGE)
                || (from == RescueStatus.REPAIRING_ONSITE && target == RescueStatus.COMPLETED)
                || (from == RescueStatus.TOW_TO_GARAGE && target == RescueStatus.COMPLETED);
        if (!ok) {
            throw new BadRequestException("Không thể chuyển từ " + from + " sang " + target);
        }

        // Chặn hoàn thành nếu còn hạng mục phát sinh PENDING chưa được giải quyết
        if (target == RescueStatus.COMPLETED) {
            List<RescueRequestItem> allItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req);
            if (allItems != null && !allItems.isEmpty()) {
                long pendingCount = allItems.stream()
                        .filter(it -> it.getStatus() == ItemStatus.PENDING)
                        .count();
                if (pendingCount > 0) {
                    throw new BadRequestException("Không thể hoàn thành đơn: Còn " + pendingCount
                            + " hạng mục phát sinh chưa được xử lý (chưa duyệt hoặc chưa hủy). Vui lòng xử lý trước khi hoàn thành.");
                }
            }
        }

        OffsetDateTime now = OffsetDateTime.now();
        req.setStatus(target);
        // Hết giai đoạn chia sẻ thì không giữ lại vị trí của khách.
        if (!CUSTOMER_SHARE_STATUSES.contains(target)) {
            clearCustomerLocation(req);
        }
        if (target == RescueStatus.TOW_TO_GARAGE || target == RescueStatus.TOWING
                || target == RescueStatus.REPAIRING_ONSITE || target == RescueStatus.COMPLETED) {
            if (req.getQuoteStatus() == null || "PENDING".equalsIgnoreCase(req.getQuoteStatus())) {
                req.setQuoteStatus("APPROVED");
                List<RescueRequestItem> pendingItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req);
                if (pendingItems != null && !pendingItems.isEmpty()) {
                    for (RescueRequestItem it : pendingItems) {
                        if (it.getStatus() == ItemStatus.PENDING && it.getPhase() != ItemPhase.AT_GARAGE) {
                            it.setStatus(ItemStatus.APPROVED);
                            it.setApprovedBy("CUSTOMER");
                        }
                    }
                    rescueRequestItemRepository.saveAll(pendingItems);
                }
            }
        }

        String historyNote = null;
        if (target == RescueStatus.EN_ROUTE) {
            req.setEnRouteAt(now);
        } else if (target == RescueStatus.ARRIVED) {
            req.setArrivedAt(now);
        } else if (target == RescueStatus.TOW_TO_GARAGE) {
            // Đánh dấu chắc chắn đơn thuộc nhóm kéo về xưởng để các bước sau (COMPLETED / AWAITING_PAYMENT) không khoá ngược lại nhân viên.
            if (req.getQuoteType() == null || "ONSITE".equalsIgnoreCase(req.getQuoteType())) {
                req.setQuoteType("TOW");
            }
            historyNote = "Đã kéo xe về tới gara & bàn giao cho xưởng · Giải phóng nhân viên và xe cứu hộ";
        } else if (target == RescueStatus.COMPLETED) {
            // Đơn sửa tại chỗ: giữ BUSY tới khi thanh toán (PAID).
            // Đơn kéo về xưởng: đã giải phóng nhân viên & xe cứu hộ từ lúc TOW_TO_GARAGE.
            req.setCompletedAt(now);
            // Chỉ trừ kho khi khách chấp nhận sửa chữa (quoteStatus = APPROVED) và sửa chữa hoàn thành thành công
            if ("APPROVED".equalsIgnoreCase(req.getQuoteStatus())) {
                try {
                    inventoryService.commitReservedStockForOrder(req, actor);
                } catch (Exception e) {
                    log.error("Lỗi tự động xuất kho khi hoàn thành đơn cứu hộ #{}: {}", req.getId(), e.getMessage(), e);
                }
            }
        }
        rescueRequestRepository.save(req);

        // Ngay khi xe đã được kéo về tới xưởng (TOW_TO_GARAGE), tự động giải phóng nhân viên & xe cứu hộ về FREE
        // để sẵn sàng nhận cuốc cứu hộ mới thay vì bị khoá BUSY 2–3 ngày chờ sửa tại xưởng.
        if (target == RescueStatus.TOW_TO_GARAGE) {
            releaseStaffAndVehicleIfIdle(req);
            if (req.getGarage() != null && req.getGarage().getOwner() != null
                    && !req.getGarage().getOwner().getId().equals(actor.getId())) {
                try {
                    notificationService.createNotification(
                            req.getGarage().getOwner(),
                            NotificationType.STAFF_ARRIVED,
                            "Xe đơn #" + req.getCode() + " đã về tới xưởng",
                            "Xe cứu hộ đã bàn giao xe vào xưởng để sửa chữa. Nhân viên và xe cứu hộ đã sẵn sàng nhận đơn mới.",
                            "RESCUE_REQUEST",
                            req.getId());
                } catch (Exception ignored) {
                }
            }
            if (req.getStaff() != null && req.getStaff().getUser() != null
                    && !req.getStaff().getUser().getId().equals(actor.getId())) {
                try {
                    notificationService.createNotification(
                            req.getStaff().getUser(),
                            NotificationType.STAFF_ARRIVED,
                            "Đã bàn giao xe đơn #" + req.getCode() + " cho xưởng",
                            "Trạng thái làm việc của bạn và xe cứu hộ đã được giải phóng để nhận cuốc mới.",
                            "RESCUE_REQUEST",
                            req.getId());
                } catch (Exception ignored) {
                }
            }
        }

        ActorType actorType = actor.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER;

        recordHistory(req, from, target, actor, actorType, historyNote);
        rescueNotifier.statusAdvanced(req, actor, target);
        return toResponseFor(actor, req);
    }

    @Override
    @Transactional
    public RescueRequestResponse updateRescuerLocation(User actor, Long requestId, double lat, double lng) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);

        RescueStatus s = req.getStatus();
        if (s != RescueStatus.ACCEPTED && s != RescueStatus.ASSIGNED && s != RescueStatus.EN_ROUTE && s != RescueStatus.ARRIVED
                && s != RescueStatus.DIAGNOSED && s != RescueStatus.REPAIRING_ONSITE && s != RescueStatus.TOWING
                && s != RescueStatus.TOW_TO_GARAGE) {
            throw new BadRequestException("Chỉ cập nhật vị trí khi đơn đang được cứu hộ");
        }

        OffsetDateTime now = OffsetDateTime.now();
        if (req.getEnRouteLat() == null && req.getEnRouteLng() == null) {
            req.setEnRouteLat(lat);
            req.setEnRouteLng(lng);
            rescueRequestRepository.save(req);
        }
        if (req.getStaff() != null) {
            boolean shouldRecordTrack = req.getRescuerLat() == null || req.getRescuerLng() == null
                    || haversineKm(req.getRescuerLat(), req.getRescuerLng(), lat, lng) >= 0.005;
            if (shouldRecordTrack) {
                try {
                    LocationTrack track = new LocationTrack();
                    track.setRequest(req);
                    track.setStaff(req.getStaff());
                    track.setLat(lat);
                    track.setLng(lng);
                    track.setRecordedAt(now);
                    locationTrackRepository.save(track);
                } catch (Exception e) {
                    log.debug("Không thể ghi nhận breadcrumb vào location_tracks: {}", e.getMessage());
                }
            }
        }
        rescueRequestRepository.updateRescuerLocationQuick(requestId, lat, lng, now);
        return RescueRequestResponse.builder()
                .id(req.getId())
                .status(s)
                .rescuerLat(lat)
                .rescuerLng(lng)
                .rescuerLocationAt(now)
                .build();
    }

    @Override
    @Transactional
    public RescueRequestResponse updateCustomerLocation(User customer, Long requestId, double lat, double lng, Double accuracy) {
        RescueRequest req = requireRequest(requestId);
        assertOwnRequest(customer, req);

        Double meetLat = req.getMeetLat();
        Double meetLng = req.getMeetLng();
        if (accuracy != null && accuracy <= MEET_POINT_MAX_ACCURACY_M) {
            double fromLat = meetLat != null ? meetLat : req.getPickupLat();
            double fromLng = meetLng != null ? meetLng : req.getPickupLng();
            if (haversineKm(fromLat, fromLng, lat, lng) > MEET_POINT_SHIFT_KM) {
                meetLat = lat;
                meetLng = lng;
            }
        }

        OffsetDateTime now = OffsetDateTime.now();
        int updated = rescueRequestRepository.updateCustomerLocationQuick(
                requestId, lat, lng, now, meetLat, meetLng, CUSTOMER_SHARE_STATUSES);
        if (updated == 0) {
            throw new BadRequestException("Chỉ chia sẻ vị trí khi nhân viên đang trên đường tới");
        }
        if (rescueRequestRepository.markCustomerShareNotified(requestId) > 0) {
            // Hai truy vấn trên đã xoá persistence context nên phải tải lại đơn.
            rescueNotifier.customerSharingLocation(requireRequest(requestId));
        }
        return RescueRequestResponse.builder()
                .id(requestId)
                .customerLat(lat)
                .customerLng(lng)
                .customerLocationAt(now)
                .meetLat(meetLat)
                .meetLng(meetLng)
                .build();
    }

    @Override
    @Transactional
    public void stopCustomerLocation(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        assertOwnRequest(customer, req);
        clearCustomerLocation(req);
        rescueRequestRepository.save(req);
    }

    // ─────────────────────────── Truy vấn ───────────────────────────

    @Override
    @Transactional
    public RescueRequestResponse getRequest(User user, Long id) {
        RescueRequest req = requireRequest(id);
        checkAndExpireRequestIfTimeout(req);
        assertCanView(user, req);
        return toResponseFor(user, req);
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listMyRequests(User customer) {
        return toResponseList(rescueRequestRepository.findCustomerRequestsEager(customer));
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listGarageOffers(User garageOwner) {
        Garage garage = requireGarage(garageOwner);
        OffsetDateTime now = OffsetDateTime.now();
        List<DispatchOffer> offers = dispatchOfferRepository
                .findByGarageAndStatusOrderByCreatedAtDesc(garage, OfferStatus.SENT)
                .stream()
                .filter(offer -> offer.getRequest().getStatus() == RescueStatus.PENDING_GARAGE)
                .filter(offer -> offer.getExpiresAt() == null || offer.getExpiresAt().isAfter(now))
                .toList();
        List<RescueRequest> reqs = offers.stream().map(DispatchOffer::getRequest).toList();
        List<RescueRequestResponse> responses = toResponseList(reqs);
        Map<Long, RescueRequestResponse> respMap = responses.stream()
                .collect(Collectors.toMap(RescueRequestResponse::getId, Function.identity(), (a, b) -> a));

        return offers.stream().map(offer -> {
            RescueRequestResponse resp = respMap.get(offer.getRequest().getId());
            if (resp == null)
                return null;
            if (offer.getQuotedFee() != null) {
                resp.setRescueFee(offer.getQuotedFee());
                resp.setMinPayableAmount(offer.getQuotedFee());
                resp.setInspectionFee(offer.getQuotedFee());
                resp.setTotalAmount(offer.getQuotedFee());
            }
            if (offer.getDistanceKm() != null) {
                resp.setDispatchDistanceKm(offer.getDistanceKm());
            }
            return resp;
        }).filter(Objects::nonNull).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listGarageActive(User garageOwner) {
        Garage garage = requireGarage(garageOwner);
        List<RescueStatus> active = List.of(
                RescueStatus.ACCEPTED, RescueStatus.ASSIGNED, RescueStatus.EN_ROUTE, RescueStatus.ARRIVED,
                RescueStatus.DIAGNOSED, RescueStatus.REPAIRING_ONSITE, RescueStatus.TOW_TO_GARAGE, RescueStatus.TOWING,
                RescueStatus.COMPLETED, RescueStatus.AWAITING_PAYMENT);
        return toResponseList(rescueRequestRepository.findGarageActiveEager(garage, active));
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listGarageHistory(User garageOwner) {
        Garage garage = requireGarage(garageOwner);
        List<RescueStatus> processedStatuses = List.of(
                RescueStatus.PAID, RescueStatus.RATED,
                RescueStatus.CANCELLED, RescueStatus.DECLINED);
        return toResponseList(rescueRequestRepository.findGarageHistoryEager(garage, processedStatuses));
    }

    @Override
    @Transactional(readOnly = true)
    public RescueRequestResponse getStaffActive(User staffUser) {
        List<GarageStaff> staffs = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(staffUser);
        if (staffs.isEmpty()) {
            return null;
        }
        return rescueRequestRepository.findByStaffInAndIsDeletedFalseOrderByCreatedAtDesc(staffs)
                .stream()
                .filter(this::isStaffActionable)
                .findFirst()
                .map(r -> toResponseFor(staffUser, r))
                .orElse(null);
    }

    private boolean isStaffActionable(RescueRequest r) {
        // Màn hình Home của thợ chỉ hiển thị đơn cứu hộ hiện trường đang khoá trạng thái làm việc.
        // Đơn đã kéo về xưởng (TOW_TO_GARAGE và bước chờ thanh toán của đơn kéo về) được xem ở tab "Tại xưởng" (/staff/workshop).
        return RescueStaffLockRules.isBlockingFieldResource(r);
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listStaffWorkshop(User staffUser) {
        List<GarageStaff> staffs = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(staffUser);
        if (staffs.isEmpty()) {
            return List.of();
        }
        return toResponseList(rescueRequestRepository.findStaffWorkshopOrdersEager(staffs));
    }

    @Override
    @Transactional(readOnly = true)
    public List<RescueRequestResponse> listStaffHistory(User staffUser) {
        List<GarageStaff> staffs = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(staffUser);
        if (staffs.isEmpty()) {
            log.warn("listStaffHistory: không tìm thấy GarageStaff cho user id={}", staffUser.getId());
            return List.of();
        }
        List<RescueStatus> doneStatuses = List.of(
                RescueStatus.PAID, RescueStatus.COMPLETED, RescueStatus.RATED, RescueStatus.CANCELLED);
        return toResponseList(rescueRequestRepository.findStaffHistoryEager(staffs, doneStatuses));
    }

    @Override
    @Transactional
    public RescueRequestResponse payByTransfer(User customer, Long requestId) {
        if (!mockTransferEnabled) {
            throw new BadRequestException("Vui lòng thanh toán chuyển khoản qua mã QR payOS");
        }
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thanh toán đơn này");
        }
        if (req.getPaymentMethod() != RequestPaymentMethod.BANK_TRANSFER) {
            throw new BadRequestException("Đơn này không thanh toán bằng chuyển khoản");
        }
        if (req.getStatus() == RescueStatus.CANCELLED || req.getStatus() == RescueStatus.DECLINED
                || req.getStatus() == RescueStatus.PAID) {
            throw new BadRequestException("Đơn không ở trạng thái chờ thanh toán");
        }
        RescueStatus from = req.getStatus();
        req.setStatus(RescueStatus.PAID);
        req.setPaidAt(OffsetDateTime.now());
        if (req.getCompletedAt() == null) {
            req.setCompletedAt(OffsetDateTime.now());
        }
        releaseStaffAndVehicleIfIdle(req);
        if (req.getCommissionRate() != null && req.getTotalAmount() != null) {
            req.setCommissionAmount(Math.round(req.getTotalAmount() * req.getCommissionRate().doubleValue()));
        }
        transferDepositToGarageIfApplicable(req);
        rescueRequestRepository.save(req);

        if ("APPROVED".equalsIgnoreCase(req.getQuoteStatus())) {
            try {
                inventoryService.commitReservedStockForOrder(req, customer);
            } catch (Exception e) {
                log.error("Lỗi xuất kho khi khách chuyển khoản đơn #{}: {}", req.getId(), e.getMessage());
            }
        }

        recordHistory(req, from, RescueStatus.PAID, customer, ActorType.CUSTOMER, "Thanh toán chuyển khoản thành công");
        rescueNotifier.paidByTransfer(req, customer);
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse confirmCashPaid(User actor, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);
        if (req.getStatus() == RescueStatus.CANCELLED || req.getStatus() == RescueStatus.DECLINED
                || req.getStatus() == RescueStatus.PAID || req.getStatus() == RescueStatus.RATED) {
            throw new BadRequestException("Đơn không ở trạng thái chờ thanh toán");
        }

        // Huỷ toàn bộ mã QR / giao dịch PayOS đang chờ (PENDING) của đơn này để tránh thanh toán trùng
        List<Payment> existingPayments = paymentRepository.findByRequestOrderByCreatedAtDesc(req);
        if (existingPayments != null) {
            for (Payment p : existingPayments) {
                if (p.getPaymentType() == PaymentType.RESCUE_ORDER && p.getStatus() == PaymentStatus.PENDING) {
                    p.setStatus(PaymentStatus.CANCELLED);
                    paymentRepository.save(p);
                }
            }
        }

        // Thợ chủ động xác nhận đã thu đủ tiền mặt trực tiếp từ khách hàng (khách không cần thao tác trên máy của họ)
        req.setPaymentMethod(RequestPaymentMethod.CASH);
        req.setCashConfirmedByCustomer(true);
        boolean isStaff = actor.getRole() == UserRole.GARAGE_STAFF;
        if (isStaff) {
            // Thợ thu tiền mặt từ khách nhưng CHƯA nộp về cho chủ gara
            req.setCashSettled(false);
            req.setCashSettledAt(null);
        } else {
            // Chủ gara trực tiếp xác nhận thu tiền mặt
            req.setCashSettled(true);
            req.setCashSettledAt(OffsetDateTime.now());
        }

        // 1. TÍNH TOÁN CHIẾT KHẤU HỆ THỐNG & ĐỐI SOÁT TIỀN MẶT
        Garage garage = req.getGarage();
        long totalAmount = req.getTotalAmount() != null && req.getTotalAmount() > 0 ? req.getTotalAmount() : 0L;

        double rawRate = 15.0;
        if (req.getCommissionRate() != null && req.getCommissionRate().doubleValue() > 0) {
            rawRate = req.getCommissionRate().doubleValue();
        } else if (garage != null && garage.getCommissionRate() != null
                && garage.getCommissionRate().doubleValue() > 0) {
            rawRate = garage.getCommissionRate().doubleValue();
        }
        double systemRate = rawRate <= 1.0 ? rawRate : rawRate / 100.0;
        long systemShare = Math.round(totalAmount * systemRate);

        // 1.5. NẾU ĐƠN CÓ TIỀN CỌC 50.000đ ĐANG ĐƯỢC SÀN GIỮ -> KẾT CHUYỂN TRẢ ĐỦ
        // 50.000đ VỀ VÍ GARA TRƯỚC KHI ĐỐI SOÁT
        transferDepositToGarageIfApplicable(req);

        // 2. KHÁCH TRẢ TIỀN MẶT CHO NHÂN VIÊN -> NHÂN VIÊN BÀN GIAO CHO GARA
        if (garage != null) {
            long currentCredit = garage.getCreditBalance() != null ? garage.getCreditBalance() : 0L;
            long newCredit = currentCredit - systemShare;
            long currentCash = garage.getCashBalance() != null ? garage.getCashBalance() : 0L;
            long autoOffset = 0L;

            if (newCredit < 0 && currentCash > 0) {
                long debt = -newCredit;
                autoOffset = Math.min(debt, currentCash);
                currentCash -= autoOffset;
                newCredit += autoOffset;
                garage.setCashBalance(currentCash);
            }

            garage.setCreditBalance(newCredit);
            garageRepository.save(garage);

            WalletTransaction garageTxn = new WalletTransaction();
            garageTxn.setGarage(garage);
            garageTxn.setWalletType(WalletType.CREDIT);
            garageTxn.setType(WalletTxnType.CASH_COLLECT_DEDUCT);
            garageTxn.setAmount(-systemShare);
            garageTxn.setBalanceAfter(currentCredit - systemShare);
            garageTxn.setRefType("RESCUE_REQUEST");
            garageTxn.setRefId(req.getId());
            garageTxn.setDescription("Trừ " + Math.round(systemRate * 100) + "% chiết khấu hoa hồng đơn tiền mặt #"
                    + req.getCode() + " từ ví tín dụng (Gara thu trực tiếp " + formatVnd(totalAmount) + ")");
            walletTransactionRepository.save(garageTxn);

            if (autoOffset > 0) {
                WalletTransaction offsetTxn = new WalletTransaction();
                offsetTxn.setGarage(garage);
                offsetTxn.setWalletType(WalletType.CASH);
                offsetTxn.setType(WalletTxnType.ADJUSTMENT);
                offsetTxn.setAmount(-autoOffset);
                offsetTxn.setBalanceAfter(currentCash);
                offsetTxn.setRefType("AUTO_OFFSET");
                offsetTxn.setRefId(req.getId());
                offsetTxn.setDescription("Tự động trừ " + formatVnd(autoOffset)
                        + " từ ví tiền mặt để bù hoa hồng âm ví tín dụng đơn #" + req.getCode());
                walletTransactionRepository.save(offsetTxn);
            }
        }

        // 3. CỘNG VÀO VÍ HỆ THỐNG (System Wallet)
        SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                .orElseGet(() -> {
                    SystemWallet sw = new SystemWallet();
                    sw.setBalance(0L);
                    sw.setTotalCommissionCollected(0L);
                    return systemWalletRepository.save(sw);
                });
        sysWallet.setBalance(sysWallet.getBalance() + systemShare);
        sysWallet.setTotalCommissionCollected(sysWallet.getTotalCommissionCollected() + systemShare);
        systemWalletRepository.save(sysWallet);

        WalletTransaction sysTxn = new WalletTransaction();
        sysTxn.setGarage(garage);
        sysTxn.setWalletType(WalletType.SYSTEM);
        sysTxn.setType(WalletTxnType.ORDER_SPLIT_SYSTEM);
        sysTxn.setAmount(systemShare);
        sysTxn.setBalanceAfter(sysWallet.getBalance());
        sysTxn.setRefType("RESCUE_REQUEST");
        sysTxn.setRefId(req.getId());
        sysTxn.setDescription(
                "Hệ thống nhận " + Math.round(systemRate * 100) + "% chiết khấu đơn tiền mặt #" + req.getCode()
                        + " từ ví Gara");
        walletTransactionRepository.save(sysTxn);

        // 4. CẬP NHẬT TRẠNG THÁI ĐƠN & GIẢI PHÓNG THỢ/XE AN TOÀN
        if (req.getCompletedAt() == null) {
            req.setCompletedAt(OffsetDateTime.now());
        }
        releaseStaffAndVehicleIfIdle(req);
        req.setCommissionRate(BigDecimal.valueOf(systemRate * 100));
        req.setCommissionAmount(systemShare);

        RescueStatus from = req.getStatus();
        req.setStatus(RescueStatus.PAID);
        req.setPaidAt(OffsetDateTime.now());
        rescueRequestRepository.save(req);

        if ("APPROVED".equalsIgnoreCase(req.getQuoteStatus())) {
            try {
                inventoryService.commitReservedStockForOrder(req, actor);
            } catch (Exception e) {
                log.error("Lỗi xuất kho khi xác nhận tiền mặt đơn #{}: {}", req.getId(), e.getMessage());
            }
        }

        ActorType actorType = isStaff ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER;
        String historyDesc = isStaff
                ? "Nhân viên xác nhận đã thu đủ tiền mặt từ khách hàng (đang giữ tiền, chưa nộp cho chủ gara)"
                : "Chủ gara xác nhận đã nhận đủ tiền mặt";
        recordHistory(req, from, RescueStatus.PAID, actor, actorType, historyDesc);
        rescueNotifier.cashConfirmed(req, actor);
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse confirmCashChoiceByCustomer(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        if (req.getStatus() == RescueStatus.CANCELLED || req.getStatus() == RescueStatus.DECLINED
                || req.getStatus() == RescueStatus.PAID) {
            throw new BadRequestException("Đơn không ở trạng thái có thể thanh toán");
        }
        req.setPaymentMethod(RequestPaymentMethod.CASH);
        req.setCashConfirmedByCustomer(true);
        rescueRequestRepository.save(req);
        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng xác nhận thanh toán tiền mặt trực tiếp");
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse submitQuote(User actor, Long requestId, Map<String, Object> body) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);

        // Ảnh hiện trường: danh sách gửi lên là toàn bộ ảnh của báo giá (tối đa MAX_QUOTE_PHOTOS).
        // Gửi lại báo giá thì ảnh cũ không còn trong danh sách bị gỡ, ảnh đã có không lưu trùng.
        List<String> quotePhotoUrls = new ArrayList<>();
        Object photoUrlsObj = body != null ? body.get("photoUrls") : null;
        if (photoUrlsObj instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof String url && !url.isBlank() && !quotePhotoUrls.contains(url.trim())) {
                    quotePhotoUrls.add(url.trim());
                }
            }
        } else if (body != null && body.get("photoUrl") instanceof String singleUrl && !singleUrl.isBlank()) {
            quotePhotoUrls.add(singleUrl.trim());
        }
        if (quotePhotoUrls.size() > MAX_QUOTE_PHOTOS) {
            throw new BadRequestException("Chỉ được gửi tối đa " + MAX_QUOTE_PHOTOS + " ảnh hiện trường cho mỗi báo giá");
        }
        if (!quotePhotoUrls.isEmpty()) {
            Set<String> kept = new HashSet<>();
            for (RescueRequestPhoto existing : photoRepository.findByRequestOrderByIdAsc(req)) {
                if (existing.getPhotoType() != PhotoType.STAFF_DIAGNOSIS) continue;
                if (quotePhotoUrls.contains(existing.getPhotoUrl()) && kept.add(existing.getPhotoUrl())) continue;
                photoRepository.delete(existing);
            }
            for (String url : quotePhotoUrls) {
                if (kept.contains(url)) continue;
                RescueRequestPhoto photo = new RescueRequestPhoto();
                photo.setRequest(req);
                photo.setPhotoUrl(url);
                photo.setPhotoType(PhotoType.STAFF_DIAGNOSIS);
                photo.setUploadedBy(actor);
                photoRepository.save(photo);
            }
        }

        List<RescueRequestItem> oldItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req);
        if (oldItems != null && !oldItems.isEmpty()) {
            if (inventoryService != null) {
                try {
                    inventoryService.releaseOrReturnStockForOrder(req, actor, "Gửi lại báo giá mới");
                } catch (Exception e) {
                    log.warn("Lỗi nhả kho khi gửi lại báo giá đơn #{}: {}", req.getId(), e.getMessage());
                }
            }
            rescueRequestItemRepository.deleteAll(oldItems);
        }

        Object itemsObj = body != null ? body.get("repairItems") : null;
        long repairSum = 0L;
        List<RescueRequestItem> savedQuoteItems = new ArrayList<>();
        if (itemsObj instanceof List<?> list) {
            for (Object o : list) {
                if (o instanceof Map<?, ?> itemMap) {
                    String name = (String) itemMap.get("name");
                    Number priceNum = (Number) itemMap.get("price");
                    Number qtyNum = (Number) itemMap.get("quantity");
                    Number serviceIdNum = (Number) itemMap.get("id");
                    if (name != null && !name.isBlank()) {
                        long price = priceNum != null ? priceNum.longValue() : 0L;
                        short qty = (qtyNum != null && qtyNum.shortValue() > 0) ? qtyNum.shortValue() : (short) 1;
                        long itemTotal = price * qty;
                        RescueRequestItem item = new RescueRequestItem();
                        item.setRequest(req);
                        item.setNameSnapshot(name);
                        item.setUnitPriceSnapshot(price);
                        item.setQuantity(qty);
                        item.setAmount(itemTotal);
                        item.setPhase(ItemPhase.ONSITE);
                        item.setStatus(ItemStatus.PENDING);
                        item.setCreatedByUser(actor);
                        if (serviceIdNum != null) {
                            serviceRepository.findById(serviceIdNum.longValue()).ifPresent(item::setService);
                        }
                        savedQuoteItems.add(rescueRequestItemRepository.save(item));
                        repairSum += itemTotal;
                    }
                }
            }
        }

        // Tạm giữ tồn kho (RESERVED) cho các phụ tùng trong báo giá
        if (!savedQuoteItems.isEmpty() && req.getGarage() != null && inventoryService != null) {
            try {
                inventoryService.reserveStockForQuoteItems(req.getGarage(), req, savedQuoteItems, actor);
            } catch (Exception e) {
                log.warn("Lỗi tạm giữ tồn kho cho báo giá đơn #{}: {}", req.getId(), e.getMessage());
            }
        }

        Number inspectionFeeNum = body != null ? (Number) body.get("inspectionFee") : null;
        Number rescueFeeNum = body != null ? (Number) body.get("rescueFee") : null;
        Number towingFeeNum = body != null ? (Number) body.get("towingFee") : null;

        boolean isTowing = (body != null && Boolean.TRUE.equals(body.get("isTowing")))
                || (body != null && "TOW".equalsIgnoreCase(String.valueOf(body.get("quoteType"))));
        if (isTowing) {
            req.setQuoteType("TOW");
            String reason = body.get("towingReason") instanceof String s ? s.trim() : null;
            req.setTowingReason(reason);
        } else {
            req.setQuoteType("ONSITE");
            req.setTowingReason(null);
        }

        if (rescueFeeNum != null && rescueFeeNum.longValue() > 0) {
            req.setRescueFee(rescueFeeNum.longValue());
        } else if (req.getRescueFee() == null || req.getRescueFee() == 0L) {
            if (inspectionFeeNum != null && inspectionFeeNum.longValue() > 0) {
                req.setRescueFee(inspectionFeeNum.longValue());
            }
        }
        if (!isTowing) {
            req.setTowingFee(0L);
        } else if (towingFeeNum != null && towingFeeNum.longValue() > 0) {
            req.setTowingFee(towingFeeNum.longValue());
        }

        req.setServiceFee(repairSum);
        long rescueFee = req.getRescueFee() != null ? req.getRescueFee() : 0L;
        long towingFee = req.getTowingFee() != null ? req.getTowingFee() : 0L;
        long total = rescueFee + towingFee + repairSum;
        req.setTotalAmount(total);
        if (req.getCommissionRate() != null) {
            req.setCommissionAmount(Math.round(total * req.getCommissionRate().doubleValue()));
        }

        RescueStatus from = req.getStatus();
        req.setStatus(RescueStatus.DIAGNOSED);
        req.setQuoteStatus("PENDING");
        rescueRequestRepository.save(req);

        ActorType actorType = actor.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF
                : ActorType.GARAGE_OWNER;
        String logNote = isTowing ? "Thợ gửi báo giá đề xuất kéo về garage" : "Thợ gửi báo giá sửa chữa tại chỗ";
        recordHistory(req, from, RescueStatus.DIAGNOSED, actor, actorType, logNote);
        rescueNotifier.quoteSubmitted(req, actor);

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse acceptQuote(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        RescueStatus from = req.getStatus();
        boolean isTow = "TOW".equalsIgnoreCase(req.getQuoteType())
                || (req.getTowingFee() != null && req.getTowingFee() > 0 && req.getTowingReason() != null);
        RescueStatus targetStatus = isTow ? RescueStatus.TOWING : RescueStatus.REPAIRING_ONSITE;

        req.setStatus(targetStatus);
        req.setQuoteStatus("APPROVED");

        List<RescueRequestItem> items = rescueRequestItemRepository.findByRequestOrderByIdAsc(req);
        if (items != null) {
            for (RescueRequestItem item : items) {
                item.setStatus(ItemStatus.APPROVED);
            }
            rescueRequestItemRepository.saveAll(items);
        }

        rescueRequestRepository.save(req);
        String historyNote = isTow ? "Khách hàng đồng ý đề xuất kéo về garage, bắt đầu kéo xe và sửa chữa tại garage"
                : "Khách hàng đồng ý duyệt báo giá, bắt đầu sửa chữa tại chỗ";
        recordHistory(req, from, targetStatus, customer, ActorType.CUSTOMER, historyNote);
        rescueNotifier.quoteAccepted(req, customer);
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse declineQuote(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        RescueStatus from = req.getStatus();
        req.setQuoteStatus("DECLINED");
        req.setServiceFee(0L);
        req.setTowingFee(0L);
        long rescueFee = req.getRescueFee() != null ? req.getRescueFee() : 0L;
        long total = rescueFee;
        req.setTotalAmount(total);
        if (req.getCommissionRate() != null) {
            req.setCommissionAmount(Math.round(total * req.getCommissionRate().doubleValue()));
        }

        List<RescueRequestItem> items = rescueRequestItemRepository.findByRequestOrderByIdAsc(req);
        if (items != null) {
            for (RescueRequestItem item : items) {
                item.setStatus(ItemStatus.REJECTED);
            }
            rescueRequestItemRepository.saveAll(items);
        }

        try {
            inventoryService.releaseOrReturnStockForOrder(req, customer, "Khách hàng từ chối báo giá sửa chữa");
        } catch (Exception e) {
            log.warn("Lỗi giải phóng tồn kho khi khách từ chối báo giá đơn #{}: {}", req.getId(), e.getMessage());
        }

        req.setStatus(RescueStatus.AWAITING_PAYMENT);
        if (req.getCompletedAt() == null) {
            req.setCompletedAt(OffsetDateTime.now());
        }
        rescueRequestRepository.save(req);
        recordHistory(req, from, RescueStatus.AWAITING_PAYMENT, customer, ActorType.CUSTOMER,
                "Khách hàng từ chối báo giá, chuyển sang thanh toán phí di chuyển đến hiện trường");
        rescueNotifier.quoteDeclined(req, customer);
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse addRepairItem(User actor, Long requestId,
            com.sras.backend.dto.request.AddRepairItemRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);

        RescueRequestItem item = new RescueRequestItem();
        item.setRequest(req);
        item.setNameSnapshot(reqDto.getName().trim());
        long unitPrice = reqDto.getPrice();
        short qty = (reqDto.getQuantity() != null && reqDto.getQuantity() > 0) ? reqDto.getQuantity() : (short) 1;
        long amount = unitPrice * qty;
        item.setUnitPriceSnapshot(unitPrice);
        item.setQuantity(qty);
        item.setAmount(amount);

        boolean isAtGarage = req.getStatus() == RescueStatus.TOW_TO_GARAGE || req.getStatus() == RescueStatus.TOWING;
        item.setPhase(isAtGarage ? ItemPhase.AT_GARAGE : ItemPhase.ONSITE);
        item.setCreatedByUser(actor);
        if (reqDto.getServiceId() != null) {
            serviceRepository.findById(reqDto.getServiceId()).ifPresent(item::setService);
        }

        boolean needsApproval = false;
        long totalGarageAmount = 0L;

        if (isAtGarage) {
            // Lấy tất cả các hạng mục phát sinh tại xưởng đã có từ trước
            List<RescueRequestItem> existingGarageItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req)
                    .stream()
                    .filter(it -> it.getPhase() == ItemPhase.AT_GARAGE)
                    .toList();
            totalGarageAmount = existingGarageItems.stream().mapToLong(RescueRequestItem::getAmount).sum() + amount;
            needsApproval = totalGarageAmount >= 500_000L || Boolean.TRUE.equals(reqDto.getRequiresApproval());

            item.setStatus(needsApproval ? ItemStatus.PENDING : ItemStatus.APPROVED);
            rescueRequestItemRepository.save(item);

            if (needsApproval) {
                // Nếu tổng chạm ngưỡng >= 500.000đ, tất cả các hạng mục tại xưởng chưa được khách chốt duyệt trước đó sẽ chuyển sang PENDING để duyệt trọn gói
                long feeToDeduct = 0L;
                for (RescueRequestItem prevItem : existingGarageItems) {
                    if (prevItem.getStatus() == ItemStatus.APPROVED
                            && !"CUSTOMER".equals(prevItem.getApprovedBy())
                            && !"STAFF_VERIFIED".equals(prevItem.getApprovedBy())) {
                        prevItem.setStatus(ItemStatus.PENDING);
                        feeToDeduct += prevItem.getAmount();
                    }
                }
                if (feeToDeduct > 0) {
                    rescueRequestItemRepository.saveAll(existingGarageItems);
                    long curFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
                    req.setServiceFee(Math.max(0L, curFee - feeToDeduct));
                    recalcTotalAmount(req);
                    rescueRequestRepository.save(req);
                }
            } else {
                long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
                req.setServiceFee(oldServiceFee + amount);
                recalcTotalAmount(req);
                rescueRequestRepository.save(req);
            }
        } else {
            // Sửa chữa tại chỗ (ONSITE)
            needsApproval = Boolean.TRUE.equals(reqDto.getRequiresApproval()) || amount >= 500_000L;
            item.setStatus(needsApproval ? ItemStatus.PENDING : ItemStatus.APPROVED);
            rescueRequestItemRepository.save(item);

            if (!needsApproval) {
                long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
                req.setServiceFee(oldServiceFee + amount);
                recalcTotalAmount(req);
                rescueRequestRepository.save(req);
            }
        }

        if (req.getCustomer() != null) {
            String title = needsApproval ? "Xác nhận phát sinh sửa chữa tại garage" : "Bổ sung hạng mục sửa chữa";
            String content = (isAtGarage && needsApproval)
                    ? "Tổng chi phí phát sinh sửa chữa tại garage là " + String.format("%,dđ", totalGarageAmount)
                            + " (≥ 500.000đ). Vui lòng vào app xác nhận trọn gói để thợ tiến hành thực hiện."
                    : (needsApproval
                            ? "Garage đề xuất thay mới: " + reqDto.getName().trim() + " (" + String.format("%,dđ", amount)
                                    + "). Vui lòng vào app xác nhận để thợ tiến hành lắp đặt."
                            : "Thợ đã bổ sung thêm: " + reqDto.getName().trim() + " (" + String.format("%,dđ", amount)
                                    + ") vào đơn sửa chữa của bạn.");
            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.SYSTEM_WARNING,
                    title,
                    content,
                    "RESCUE_REQUEST",
                    req.getId());
        }

        if (req.getGarage() != null && inventoryService != null) {
            try {
                inventoryService.deductStockImmediatelyForApprovedItem(req, item, actor);
            } catch (Exception e) {
                log.warn("Lỗi giữ chỗ tồn kho khi thêm phụ tùng #{}: {}", item.getId(), e.getMessage());
            }
        }

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse deleteRepairItem(User actor, Long requestId, Long itemId) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);

        RescueRequestItem item = rescueRequestItemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy phụ tùng phát sinh"));
        if (!item.getRequest().getId().equals(req.getId())) {
            throw new BadRequestException("Phụ tùng không thuộc đơn cứu hộ này");
        }

        // Nếu hạng mục đã được cộng vào chi phí (APPROVED), khấu trừ lại khỏi service_fee
        if (item.getStatus() == ItemStatus.APPROVED) {
            long curServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
            req.setServiceFee(Math.max(0L, curServiceFee - item.getAmount()));
            recalcTotalAmount(req);
            rescueRequestRepository.save(req);
        }

        if (inventoryService != null) {
            try {
                inventoryService.releaseOrReturnStockForItems(req, List.of(item), actor, "Thợ xóa hạng mục phát sinh do thêm nhầm");
            } catch (Exception e) {
                log.warn("Lỗi nhả kho khi xóa hạng mục #{}: {}", itemId, e.getMessage());
            }
        }

        rescueRequestItemRepository.delete(item);

        recordHistory(req, req.getStatus(), req.getStatus(), actor,
                actor.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Đã xóa hạng mục phát sinh do thêm nhầm: " + item.getNameSnapshot());

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse approveRepairItem(User customer, Long requestId, Long itemId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        RescueRequestItem item = rescueRequestItemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy phụ tùng phát sinh"));
        if (!item.getRequest().getId().equals(req.getId())) {
            throw new BadRequestException("Phụ tùng không thuộc đơn cứu hộ này");
        }
        if (item.getStatus() != ItemStatus.PENDING) {
            throw new BadRequestException("Hạng mục này đã được phản hồi trước đó (" + item.getStatus() + ")");
        }

        item.setStatus(ItemStatus.APPROVED);
        item.setApprovedBy("CUSTOMER");
        item.setRespondedAt(OffsetDateTime.now());
        rescueRequestItemRepository.save(item);

        long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
        long newServiceFee = oldServiceFee + item.getAmount();
        req.setServiceFee(newServiceFee);

        long rescueFee = req.getRescueFee() != null ? req.getRescueFee() : 0L;
        long towingFee = req.getTowingFee() != null ? req.getTowingFee() : 0L;
        long total = rescueFee + towingFee + newServiceFee;
        req.setTotalAmount(total);
        if (req.getCommissionRate() != null) {
            req.setCommissionAmount(Math.round(total * req.getCommissionRate().doubleValue()));
        }
        rescueRequestRepository.save(req);

        // Gửi thông báo cho thợ / gara
        User staffUser = (req.getStaff() != null && req.getStaff().getUser() != null) ? req.getStaff().getUser()
                : (req.getGarage() != null ? req.getGarage().getOwner() : null);
        if (staffUser != null) {
            notificationService.createNotification(
                    staffUser,
                    NotificationType.QUOTE_RESPONDED,
                    "Khách đã duyệt phụ tùng",
                    "Khách hàng đã đồng ý thay: " + item.getNameSnapshot() + " (" + String.format("%,dđ", item.getAmount()) + "). Bạn có thể tiến hành lắp đặt.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng đồng ý thay thế phụ tùng phát sinh: " + item.getNameSnapshot() + " (" + String.format("%,dđ", item.getAmount()) + ")");

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse rejectRepairItem(User customer, Long requestId, Long itemId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        RescueRequestItem item = rescueRequestItemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy phụ tùng phát sinh"));
        if (!item.getRequest().getId().equals(req.getId())) {
            throw new BadRequestException("Phụ tùng không thuộc đơn cứu hộ này");
        }
        if (item.getStatus() != ItemStatus.PENDING) {
            throw new BadRequestException("Hạng mục này đã được phản hồi trước đó (" + item.getStatus() + ")");
        }

        item.setStatus(ItemStatus.REJECTED);
        item.setApprovedBy("CUSTOMER");
        item.setRespondedAt(OffsetDateTime.now());
        rescueRequestItemRepository.save(item);

        if (inventoryService != null) {
            try {
                inventoryService.releaseOrReturnStockForItems(req, List.of(item), customer, "Khách hàng từ chối hạng mục phát sinh");
            } catch (Exception e) {
                log.warn("Lỗi nhả kho khi khách từ chối hạng mục #{}: {}", itemId, e.getMessage());
            }
        }

        User staffUser = (req.getStaff() != null && req.getStaff().getUser() != null) ? req.getStaff().getUser()
                : (req.getGarage() != null ? req.getGarage().getOwner() : null);
        if (staffUser != null) {
            notificationService.createNotification(
                    staffUser,
                    NotificationType.SYSTEM_WARNING,
                    "Khách từ chối phụ tùng",
                    "Khách hàng KHÔNG đồng ý thay: " + item.getNameSnapshot() + ". Vui lòng giữ nguyên linh kiện cũ.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng từ chối thay thế phụ tùng phát sinh: " + item.getNameSnapshot());

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse staffConfirmRepairItem(User staff, Long requestId, Long itemId,
            com.sras.backend.dto.request.StaffConfirmItemRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(staff, req);

        RescueRequestItem item = rescueRequestItemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy phụ tùng phát sinh"));
        if (!item.getRequest().getId().equals(req.getId())) {
            throw new BadRequestException("Phụ tùng không thuộc đơn cứu hộ này");
        }
        if (item.getStatus() != ItemStatus.PENDING) {
            throw new BadRequestException("Hạng mục này đã được xử lý trước đó (" + item.getStatus() + ")");
        }

        item.setStatus(ItemStatus.APPROVED);
        item.setApprovedBy("STAFF_VERIFIED");
        if (reqDto != null) {
            item.setApprovalNote(reqDto.getNote());
            item.setEvidencePhotoUrl(reqDto.getEvidencePhotoUrl());
        }
        item.setRespondedAt(OffsetDateTime.now());
        rescueRequestItemRepository.save(item);

        long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
        long newServiceFee = oldServiceFee + item.getAmount();
        req.setServiceFee(newServiceFee);

        long rescueFee = req.getRescueFee() != null ? req.getRescueFee() : 0L;
        long towingFee = req.getTowingFee() != null ? req.getTowingFee() : 0L;
        long total = rescueFee + towingFee + newServiceFee;
        req.setTotalAmount(total);
        if (req.getCommissionRate() != null) {
            req.setCommissionAmount(Math.round(total * req.getCommissionRate().doubleValue()));
        }
        rescueRequestRepository.save(req);

        // Gửi thông báo cho khách hàng
        if (req.getCustomer() != null) {
            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.QUOTE_RESPONDED,
                    "Gara đã xác nhận phụ tùng phát sinh",
                    "Gara đã xác nhận thay thế: " + item.getNameSnapshot() + " (" + String.format("%,dđ", item.getAmount()) + ") theo thỏa thuận trực tiếp.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), staff,
                staff.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Thợ xác nhận thay thế phụ tùng theo thỏa thuận trực tiếp: " + item.getNameSnapshot() + " (" + String.format("%,dđ", item.getAmount()) + ")");

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse staffRejectRepairItem(User staff, Long requestId, Long itemId,
            com.sras.backend.dto.request.StaffConfirmItemRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(staff, req);

        RescueRequestItem item = rescueRequestItemRepository.findById(itemId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy phụ tùng phát sinh"));
        if (!item.getRequest().getId().equals(req.getId())) {
            throw new BadRequestException("Phụ tùng không thuộc đơn cứu hộ này");
        }
        if (item.getStatus() != ItemStatus.PENDING) {
            throw new BadRequestException("Hạng mục này đã được xử lý trước đó (" + item.getStatus() + ")");
        }

        item.setStatus(ItemStatus.REJECTED);
        item.setApprovedBy("STAFF_REJECTED");
        item.setApprovalNote(reqDto != null && reqDto.getNote() != null ? reqDto.getNote() : "Không thực hiện / khách từ chối thay thế");
        item.setRespondedAt(OffsetDateTime.now());
        rescueRequestItemRepository.save(item);

        recordHistory(req, req.getStatus(), req.getStatus(), staff,
                staff.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Hủy bỏ hạng mục phát sinh không thực hiện: " + item.getNameSnapshot());

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse updateEstimatedCompletion(User actor, Long requestId,
            com.sras.backend.dto.request.UpdateEstimatedCompletionRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(actor, req);

        req.setEstimatedCompletionAt(reqDto.getEstimatedCompletionAt());
        rescueRequestRepository.save(req);

        String timeStr = reqDto.getEstimatedCompletionAt() != null
                ? reqDto.getEstimatedCompletionAt().format(java.time.format.DateTimeFormatter.ofPattern("HH:mm dd/MM/yyyy"))
                : "chưa xác định";
        String note = "Garage cập nhật thời gian dự kiến hoàn thành: " + timeStr;
        recordHistory(req, req.getStatus(), req.getStatus(), actor,
                actor.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER, note);

        if (req.getCustomer() != null && reqDto.getEstimatedCompletionAt() != null) {
            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.SYSTEM_WARNING,
                    "Hẹn giờ hoàn thành sửa chữa",
                    "Garage " + (req.getGarage() != null ? req.getGarage().getName() : "")
                            + " dự kiến hoàn thành xe của bạn vào lúc " + timeStr + ".",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse approveAllRepairItems(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        List<RescueRequestItem> pendingItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req)
                .stream()
                .filter(it -> it.getStatus() == ItemStatus.PENDING)
                .toList();
        if (pendingItems.isEmpty()) {
            throw new BadRequestException("Không có hạng mục nào đang chờ phê duyệt");
        }

        OffsetDateTime now = OffsetDateTime.now();
        long addedFee = 0L;
        for (RescueRequestItem it : pendingItems) {
            it.setStatus(ItemStatus.APPROVED);
            it.setApprovedBy("CUSTOMER");
            it.setRespondedAt(now);
            addedFee += it.getAmount();
        }
        rescueRequestItemRepository.saveAll(pendingItems);

        long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
        req.setServiceFee(oldServiceFee + addedFee);
        recalcTotalAmount(req);
        rescueRequestRepository.save(req);

        User staffUser = (req.getStaff() != null && req.getStaff().getUser() != null) ? req.getStaff().getUser()
                : (req.getGarage() != null ? req.getGarage().getOwner() : null);
        if (staffUser != null) {
            notificationService.createNotification(
                    staffUser,
                    NotificationType.QUOTE_RESPONDED,
                    "Khách đã duyệt toàn bộ phát sinh",
                    "Khách hàng đã đồng ý duyệt toàn bộ " + pendingItems.size() + " hạng mục phát sinh (+ "
                            + String.format("%,dđ", addedFee) + "). Bạn có thể tiến hành sửa chữa.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng đồng ý phê duyệt toàn bộ " + pendingItems.size() + " hạng mục phát sinh (+ "
                        + String.format("%,dđ", addedFee) + ")");

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse rejectAllRepairItems(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thực hiện đơn này");
        }
        List<RescueRequestItem> pendingItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req)
                .stream()
                .filter(it -> it.getStatus() == ItemStatus.PENDING)
                .toList();
        if (pendingItems.isEmpty()) {
            throw new BadRequestException("Không có hạng mục nào đang chờ phê duyệt");
        }

        OffsetDateTime now = OffsetDateTime.now();
        for (RescueRequestItem it : pendingItems) {
            it.setStatus(ItemStatus.REJECTED);
            it.setApprovedBy("CUSTOMER");
            it.setRespondedAt(now);
        }
        rescueRequestItemRepository.saveAll(pendingItems);

        if (inventoryService != null) {
            try {
                inventoryService.releaseOrReturnStockForItems(req, pendingItems, customer, "Khách hàng từ chối toàn bộ hạng mục phát sinh");
            } catch (Exception e) {
                log.warn("Lỗi nhả kho khi khách từ chối toàn bộ phát sinh đơn #{}: {}", requestId, e.getMessage());
            }
        }

        User staffUser = (req.getStaff() != null && req.getStaff().getUser() != null) ? req.getStaff().getUser()
                : (req.getGarage() != null ? req.getGarage().getOwner() : null);
        if (staffUser != null) {
            notificationService.createNotification(
                    staffUser,
                    NotificationType.SYSTEM_WARNING,
                    "Khách từ chối phát sinh",
                    "Khách hàng KHÔNG đồng ý các hạng mục phát sinh tại garage. Vui lòng giữ nguyên linh kiện cũ.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng từ chối toàn bộ " + pendingItems.size() + " hạng mục phát sinh tại garage");

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse staffConfirmAllRepairItems(User staff, Long requestId,
            com.sras.backend.dto.request.StaffConfirmItemRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(staff, req);

        List<RescueRequestItem> pendingItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req)
                .stream()
                .filter(it -> it.getStatus() == ItemStatus.PENDING)
                .toList();
        if (pendingItems.isEmpty()) {
            throw new BadRequestException("Không có hạng mục nào đang chờ phê duyệt");
        }

        OffsetDateTime now = OffsetDateTime.now();
        long addedFee = 0L;
        String note = reqDto != null && reqDto.getNote() != null ? reqDto.getNote() : "Khách đồng ý trực tiếp / qua điện thoại";
        String photoUrl = reqDto != null ? reqDto.getEvidencePhotoUrl() : null;

        for (RescueRequestItem it : pendingItems) {
            it.setStatus(ItemStatus.APPROVED);
            it.setApprovedBy("STAFF_VERIFIED");
            it.setApprovalNote(note);
            it.setEvidencePhotoUrl(photoUrl);
            it.setRespondedAt(now);
            addedFee += it.getAmount();
        }
        rescueRequestItemRepository.saveAll(pendingItems);

        long oldServiceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
        req.setServiceFee(oldServiceFee + addedFee);
        recalcTotalAmount(req);
        rescueRequestRepository.save(req);

        if (req.getCustomer() != null) {
            notificationService.createNotification(
                    req.getCustomer(),
                    NotificationType.QUOTE_RESPONDED,
                    "Gara đã xác nhận phát sinh tại xưởng",
                    "Gara đã xác nhận thay thế " + pendingItems.size() + " hạng mục phát sinh (+ "
                            + String.format("%,dđ", addedFee) + ") theo thỏa thuận trực tiếp.",
                    "RESCUE_REQUEST",
                    req.getId());
        }
        recordHistory(req, req.getStatus(), req.getStatus(), staff,
                staff.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Thợ xác nhận " + pendingItems.size() + " hạng mục phát sinh theo thỏa thuận trực tiếp (+ "
                        + String.format("%,dđ", addedFee) + ")");

        return toResponse(req);
    }

    @Override
    @Transactional
    public RescueRequestResponse staffRejectAllRepairItems(User staff, Long requestId,
            com.sras.backend.dto.request.StaffConfirmItemRequest reqDto) {
        RescueRequest req = requireRequest(requestId);
        assertGarageSideAccess(staff, req);

        List<RescueRequestItem> pendingItems = rescueRequestItemRepository.findByRequestOrderByIdAsc(req)
                .stream()
                .filter(it -> it.getStatus() == ItemStatus.PENDING)
                .toList();
        if (pendingItems.isEmpty()) {
            throw new BadRequestException("Không có hạng mục nào đang chờ phê duyệt");
        }

        OffsetDateTime now = OffsetDateTime.now();
        String note = (reqDto != null && reqDto.getNote() != null) ? reqDto.getNote() : "Gara hủy bỏ / không thực hiện";

        for (RescueRequestItem it : pendingItems) {
            it.setStatus(ItemStatus.REJECTED);
            it.setApprovedBy("STAFF_REJECTED");
            it.setApprovalNote(note);
            it.setRespondedAt(now);
        }
        rescueRequestItemRepository.saveAll(pendingItems);

        if (inventoryService != null) {
            try {
                inventoryService.releaseOrReturnStockForItems(req, pendingItems, staff, "Gara hủy bỏ toàn bộ phát sinh");
            } catch (Exception e) {
                log.warn("Lỗi nhả kho khi gara hủy phát sinh đơn #{}: {}", requestId, e.getMessage());
            }
        }

        recordHistory(req, req.getStatus(), req.getStatus(), staff,
                staff.getRole() == UserRole.GARAGE_STAFF ? ActorType.GARAGE_STAFF : ActorType.GARAGE_OWNER,
                "Hủy bỏ toàn bộ " + pendingItems.size() + " hạng mục phát sinh không thực hiện tại garage");

        return toResponse(req);
    }

    private void recalcTotalAmount(RescueRequest req) {
        long rescueFee = req.getRescueFee() != null ? req.getRescueFee() : 0L;
        long towingFee = req.getTowingFee() != null ? req.getTowingFee() : 0L;
        long serviceFee = req.getServiceFee() != null ? req.getServiceFee() : 0L;
        long total = rescueFee + towingFee + serviceFee;
        req.setTotalAmount(total);
        if (req.getCommissionRate() != null) {
            req.setCommissionAmount(Math.round(total * req.getCommissionRate().doubleValue()));
        }
    }

    // ─────────────────────────── Helpers ───────────────────────────

    private Garage requireGarage(User owner) {
        return garageRepository.findByOwner(owner)
                .orElseThrow(() -> new BadRequestException("Bạn chưa sở hữu gara nào"));
    }

    private RescueRequest requireRequest(Long id) {
        return rescueRequestRepository.findByIdAndIsDeletedFalse(id)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy yêu cầu cứu hộ"));
    }

    private void assertCanView(User user, RescueRequest req) {
        if (req.getCustomer().getId().equals(user.getId()))
            return;
        if (user.getRole() == UserRole.GARAGE_OWNER) {
            Garage g = garageRepository.findByOwner(user).orElse(null);
            if (g != null && ((req.getGarage() != null && req.getGarage().getId().equals(g.getId()))
                    || dispatchOfferRepository.findByRequestAndGarage(req, g).isPresent())) {
                return;
            }
        }
        if (user.getRole() == UserRole.GARAGE_STAFF && req.getStaff() != null
                && req.getStaff().getUser().getId().equals(user.getId())) {
            return;
        }
        throw new UnauthorizedException("Bạn không có quyền xem yêu cầu này");
    }

    /**
     * "Phía gara" của một đơn = CHỈ chủ gara đã nhận đơn hoặc nhân viên được gán vào đơn (business-rules §1).
     * Khách, nhân viên chưa được gán (kể cả cùng gara) và người của gara khác đều bị chặn — các thao tác dùng hàm này
     * gồm thu tiền mặt, đổi trạng thái, báo giá, hạng mục phát sinh nên không được nới thêm ngoại lệ.
     */
    private void assertGarageSideAccess(User user, RescueRequest req) {
        if (user.getRole() == UserRole.GARAGE_OWNER) {
            Garage g = garageRepository.findByOwner(user).orElse(null);
            if (g != null && req.getGarage() != null && req.getGarage().getId().equals(g.getId()))
                return;
        }
        if (user.getRole() == UserRole.GARAGE_STAFF) {
            if (req.getStaff() != null && req.getStaff().getUser() != null
                    && req.getStaff().getUser().getId().equals(user.getId()))
                return;
        }
        throw new UnauthorizedException("Bạn không có quyền cập nhật yêu cầu này");
    }

    private void assertOwnRequest(User customer, RescueRequest req) {
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền cập nhật yêu cầu này");
        }
    }

    private void clearCustomerLocation(RescueRequest req) {
        req.setCustomerLat(null);
        req.setCustomerLng(null);
        req.setCustomerLocationAt(null);
        req.setMeetLat(null);
        req.setMeetLng(null);
    }

    private void recordHistory(RescueRequest req, RescueStatus from, RescueStatus to,
            User actor, ActorType actorType, String note) {
        RescueStatusHistory h = new RescueStatusHistory();
        h.setRequest(req);
        h.setFromStatus(from);
        h.setToStatus(to);
        h.setChangedByUser(actor);
        h.setActorType(actorType);
        h.setNote(note);
        statusHistoryRepository.save(h);
    }

    private String generateCode() {
        String code;
        int guard = 0;
        do {
            code = "RQ" + Long.toString(System.currentTimeMillis(), 36).toUpperCase()
                    + Integer.toString((int) (Math.random() * 1296), 36).toUpperCase();
            guard++;
        } while (rescueRequestRepository.existsByCode(code) && guard < 5);
        return code;
    }

    private boolean capabilityMatches(Capability cap, VehicleType type) {
        if (cap == Capability.BOTH)
            return true;
        return (cap == Capability.CAR && type == VehicleType.CAR)
                || (cap == Capability.MOTORBIKE && type == VehicleType.MOTORBIKE);
    }

    private double haversineKm(double lat1, double lng1, double lat2, double lng2) {
        double r = 6371.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                        * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    /** Như {@link #toResponse}, thêm vị trí khách nếu người xem là chính khách hoặc nhân viên được giao. */
    private RescueRequestResponse toResponseFor(User viewer, RescueRequest r) {
        RescueRequestResponse res = toResponse(r);
        if (res == null || r.getCustomerLocationAt() == null || !CUSTOMER_SHARE_STATUSES.contains(r.getStatus())) {
            return res;
        }
        boolean isCustomer = r.getCustomer() != null && r.getCustomer().getId().equals(viewer.getId());
        boolean isAssignedStaff = r.getStaff() != null && r.getStaff().getUser() != null && r.getStaff().getUser().getId().equals(viewer.getId());
        if (isCustomer || isAssignedStaff) {
            res.setCustomerLat(r.getCustomerLat());
            res.setCustomerLng(r.getCustomerLng());
            res.setCustomerLocationAt(r.getCustomerLocationAt());
            res.setCustomerLocationAgeSec(Duration.between(r.getCustomerLocationAt(), OffsetDateTime.now()).toSeconds());
            res.setMeetLat(r.getMeetLat());
            res.setMeetLng(r.getMeetLng());
        }
        return res;
    }

    private RescueRequestResponse toResponse(RescueRequest r) {
        if (r == null)
            return null;
        List<RescueRequestResponse> list = toResponseList(List.of(r));
        return list.isEmpty() ? null : list.get(0);
    }

    private List<RescueRequestResponse> toResponseList(List<RescueRequest> requests) {
        if (requests == null || requests.isEmpty()) {
            return Collections.emptyList();
        }

        List<Long> requestIds = requests.stream().map(RescueRequest::getId).filter(Objects::nonNull).toList();
        List<Long> garageIds = requests.stream().map(RescueRequest::getGarage).filter(Objects::nonNull)
                .map(Garage::getId).distinct().toList();
        List<Long> staffIds = requests.stream().map(RescueRequest::getStaff).filter(Objects::nonNull)
                .map(GarageStaff::getId).distinct().toList();

        // 1. Batch load garage ratings
        Map<Long, RatingRepository.GarageRatingAgg> garageAggMap = new HashMap<>();
        if (!garageIds.isEmpty()) {
            ratingRepository.aggregateByGarages(garageIds).forEach(a -> garageAggMap.put(a.getGarageId(), a));
        }

        // 2. Batch load staff ratings
        Map<Long, RatingRepository.StaffRatingAgg> staffAggMap = new HashMap<>();
        if (!staffIds.isEmpty()) {
            ratingRepository.aggregateByStaff(staffIds).forEach(a -> staffAggMap.put(a.getStaffId(), a));
        }

        // 3. Batch load rated request IDs
        Set<Long> ratedRequestIds = new HashSet<>();
        if (!requestIds.isEmpty()) {
            ratedRequestIds.addAll(ratingRepository.findRatedRequestIds(requestIds,
                    com.sras.backend.entity.enums.RatingDirection.CUSTOMER_TO_GARAGE));
        }

        // 4. Batch load photos
        Map<Long, List<String>> photosMap = new HashMap<>();
        Map<Long, List<String>> customerPhotosMap = new HashMap<>();
        Map<Long, List<String>> diagnosisPhotosMap = new HashMap<>();
        if (!requestIds.isEmpty()) {
            List<RescueRequestPhoto> photos = photoRepository.findByRequestIdIn(requestIds);
            for (RescueRequestPhoto p : photos) {
                if (p.getRequest() != null && p.getRequest().getId() != null) {
                    Long reqId = p.getRequest().getId();
                    photosMap.computeIfAbsent(reqId, k -> new ArrayList<>()).add(p.getPhotoUrl());
                    if (p.getPhotoType() == PhotoType.STAFF_DIAGNOSIS
                            || p.getPhotoType() == PhotoType.STAFF_COMPLETION) {
                        diagnosisPhotosMap.computeIfAbsent(reqId, k -> new ArrayList<>()).add(p.getPhotoUrl());
                    } else {
                        customerPhotosMap.computeIfAbsent(reqId, k -> new ArrayList<>()).add(p.getPhotoUrl());
                    }
                }
            }
        }

        // 5. Batch load repair items
        Map<Long, List<RescueRequestResponse.RescueRequestItemResponse>> itemsMap = new HashMap<>();
        if (!requestIds.isEmpty()) {
            List<RescueRequestItem> items = rescueRequestItemRepository.findByRequestIdIn(requestIds);
            for (RescueRequestItem i : items) {
                if (i.getRequest() != null && i.getRequest().getId() != null) {
                    itemsMap.computeIfAbsent(i.getRequest().getId(), k -> new ArrayList<>())
                            .add(RescueRequestResponse.RescueRequestItemResponse.builder()
                                    .id(i.getId())
                                    .serviceId(i.getService() != null ? i.getService().getId() : null)
                                    .name(i.getNameSnapshot())
                                    .price(i.getUnitPriceSnapshot())
                                    .quantity(i.getQuantity())
                                    .amount(i.getAmount())
                                    .status(i.getStatus() != null ? i.getStatus().name() : null)
                                    .phase(i.getPhase() != null ? i.getPhase().name() : null)
                                    .approvedBy(i.getApprovedBy())
                                    .approvalNote(i.getApprovalNote())
                                    .evidencePhotoUrl(i.getEvidencePhotoUrl())
                                    .respondedAt(i.getRespondedAt())
                                    .build());
                }
            }
        }

        return requests.stream().map(r -> toResponseFast(
                r, garageAggMap, staffAggMap, ratedRequestIds,
                photosMap, customerPhotosMap, diagnosisPhotosMap, itemsMap)).toList();
    }

    private RescueRequestResponse toResponseFast(
            RescueRequest r,
            Map<Long, RatingRepository.GarageRatingAgg> garageAggMap,
            Map<Long, RatingRepository.StaffRatingAgg> staffAggMap,
            Set<Long> ratedRequestIds,
            Map<Long, List<String>> photosMap,
            Map<Long, List<String>> customerPhotosMap,
            Map<Long, List<String>> diagnosisPhotosMap,
            Map<Long, List<RescueRequestResponse.RescueRequestItemResponse>> itemsMap) {

        RescueRequestResponse.RescueRequestResponseBuilder b = RescueRequestResponse.builder()
                .id(r.getId())
                .code(r.getCode())
                .status(r.getStatus())
                .vehicleType(r.getVehicleType())
                .symptom(r.getSymptom())
                .pickupLat(r.getPickupLat())
                .pickupLng(r.getPickupLng())
                .pickupAddress(r.getPickupAddress())
                .locationNote(r.getLocationNote())
                .paymentMethod(r.getPaymentMethod())
                .cashConfirmedByCustomer(Boolean.TRUE.equals(r.getCashConfirmedByCustomer()))
                .cashSettled(Boolean.TRUE.equals(r.getCashSettled()))
                .cashSettledAt(r.getCashSettledAt())
                .quoteStatus(r.getQuoteStatus())
                .quoteType(r.getQuoteType())
                .towingReason(r.getTowingReason())
                .isTowing(
                        "TOW".equalsIgnoreCase(r.getQuoteType()) || (r.getTowingFee() != null && r.getTowingFee() > 0))
                .rescueFee(r.getRescueFee())
                .totalAmount(r.getTotalAmount())
                .dispatchDistanceKm(r.getDispatchDistanceKm())
                .createdAt(r.getCreatedAt())
                .enRouteAt(r.getEnRouteAt())
                .arrivedAt(r.getArrivedAt())
                .completedAt(r.getCompletedAt())
                .cancelReason(r.getCancelReason())
                .customerIpAddress(r.getCustomerIpAddress())
                .deviceId(r.getCustomerIpAddress())
                .cancelledAt(r.getCancelledAt() != null ? r.getCancelledAt()
                        : (r.getStatus() == RescueStatus.CANCELLED ? r.getUpdatedAt() : null))
                .cancelledBy(r.getCancelledBy() != null ? r.getCancelledBy().name() : null)
                .rescuerLat(r.getRescuerLat())
                .rescuerLng(r.getRescuerLng())
                .rescuerLocationAt(r.getRescuerLocationAt())
                .bomReportedAt(r.getBomReportedAt())
                .bomWaitingMinutes(r.getBomWaitingMinutes())
                .bomReason(r.getBomReason())
                .bomPhotoUrl(r.getBomPhotoUrl())
                .customerCounterExplanation(r.getCustomerCounterExplanation())
                .customerCounterPhotoUrl(r.getCustomerCounterPhotoUrl())
                .gasCompensationAmount(r.getGasCompensationAmount())
                .gasCompensationStatus(r.getGasCompensationStatus())
                .depositRequired(Boolean.TRUE.equals(r.getDepositRequired()))
                .depositAmount(r.getDepositAmount() != null ? r.getDepositAmount() : 0L)
                .depositStatus(r.getDepositStatus() != null ? r.getDepositStatus() : "NONE")
                .depositPaymentLink(r.getDepositPaymentLink())
                .depositPaidAt(r.getDepositPaidAt())
                .contactPhone(r.getContactPhone());

        if (r.getCustomerVehicle() != null) {
            CustomerVehicle cv = r.getCustomerVehicle();
            b.customerVehicle(RescueRequestResponse.CustomerVehicleInfo.builder()
                    .id(cv.getId())
                    .licensePlate(cv.getLicensePlate())
                    .brand(cv.getBrand())
                    .model(cv.getModel())
                    .color(cv.getColor())
                    .vehicleType(cv.getVehicleType() != null ? cv.getVehicleType().name() : null)
                    .build());
        }

        User c = r.getCustomer();
        if (c != null) {
            b.customer(RescueRequestResponse.CustomerInfo.builder()
                    .id(c.getId())
                    .name(c.getFullName())
                    .phone(StringUtils.hasText(r.getContactPhone()) ? r.getContactPhone().trim() : c.getPhone())
                    .avatarUrl(c.getAvatarUrl())
                    .build());
        }

        Garage g = r.getGarage();
        if (g != null) {
            RatingRepository.GarageRatingAgg gAgg = garageAggMap.get(g.getId());
            String gAvatar = g.getOwner() != null ? g.getOwner().getAvatarUrl() : null;
            b.garage(RescueRequestResponse.GarageInfo.builder()
                    .id(g.getId())
                    .name(g.getName())
                    .avatarUrl(gAvatar)
                    .phone(StringUtils.hasText(g.getPhone()) ? g.getPhone()
                            : (g.getOwner() != null && StringUtils.hasText(g.getOwner().getPhone())
                                    ? g.getOwner().getPhone().trim()
                                    : null))
                    .address(g.getAddress())
                    .avgRating(gAgg != null ? avgOf(gAgg.getAvgStars(), gAgg.getCnt()) : null)
                    .ratingCount(gAgg != null ? countOf(gAgg.getCnt()) : 0)
                    .lat(g.getLat())
                    .lng(g.getLng())
                    .build());
        }

        GarageStaff staff = r.getStaff();
        if (staff != null) {
            RatingRepository.StaffRatingAgg sAgg = staffAggMap.get(staff.getId());
            User su = staff.getUser();
            String sAvatar = su != null ? su.getAvatarUrl() : null;
            b.staff(RescueRequestResponse.StaffInfo.builder()
                    .id(staff.getId())
                    .name(su != null ? su.getFullName() : (staff.getId() != null ? "Nhân viên cứu hộ" : null))
                    .avatarUrl(sAvatar)
                    .phone(su != null ? su.getPhone() : null)
                    .rating(sAgg != null ? avgOf(sAgg.getAvgStars(), sAgg.getCnt()) : null)
                    .ratingCount(sAgg != null ? countOf(sAgg.getCnt()) : 0)
                    .build());
        }

        RescueVehicle v = r.getRescueVehicle();
        if (v != null) {
            b.rescueVehicle(RescueRequestResponse.RescueVehicleInfo.builder()
                    .id(v.getId())
                    .licensePlate(v.getLicensePlate())
                    .vehicleKind(v.getVehicleKind() != null ? v.getVehicleKind().name() : null)
                    .build());
        }

        List<RescueRequestResponse.RescueRequestItemResponse> items = itemsMap.get(r.getId());
        if (items != null && !items.isEmpty()) {
            b.repairItems(items);
        }
        boolean isDeclinedQuote = "DECLINED".equalsIgnoreCase(r.getQuoteStatus());

        long rescueFee = r.getRescueFee() != null ? r.getRescueFee() : 0L;
        long towingFee = isDeclinedQuote ? 0L : (r.getTowingFee() != null ? r.getTowingFee() : 0L);
        long serviceFee = isDeclinedQuote ? 0L : (r.getServiceFee() != null ? r.getServiceFee() : 0L);
        long totalAmount = isDeclinedQuote ? rescueFee
                : (r.getTotalAmount() != null ? r.getTotalAmount() : (rescueFee + towingFee + serviceFee));

        boolean hasDepositPaid = Boolean.TRUE.equals(r.getDepositRequired())
                && ("PAID".equals(r.getDepositStatus()) || "TRANSFERRED_TO_GARAGE".equals(r.getDepositStatus()));
        long depositDeduction = hasDepositPaid ? 50000L : 0L;

        b.rescueFee(rescueFee);
        b.towingFee(towingFee);
        b.serviceFee(serviceFee);
        b.totalAmount(Math.max(0L, totalAmount - depositDeduction));
        b.minPayableAmount(Math.max(0L, rescueFee - depositDeduction));
        b.inspectionFee(rescueFee);
        b.repairFee(serviceFee);
        b.isTowing(!isDeclinedQuote
                && ("TOW".equalsIgnoreCase(r.getQuoteType()) || (r.getTowingFee() != null && r.getTowingFee() > 0)));
        applyCommission(b, r, totalAmount);

        List<String> photos = photosMap.get(r.getId());
        b.photos(photos != null ? photos : Collections.emptyList());

        List<String> customerPhotos = customerPhotosMap.get(r.getId());
        b.customerPhotos(customerPhotos != null ? customerPhotos : Collections.emptyList());

        List<String> diagnosisPhotos = diagnosisPhotosMap.get(r.getId());
        b.diagnosisPhotos(diagnosisPhotos != null ? diagnosisPhotos : Collections.emptyList());

        b.rated(ratedRequestIds.contains(r.getId()));
        b.estimatedCompletionAt(r.getEstimatedCompletionAt());

        return b.build();
    }

    private static final Set<RescueStatus> COMMISSION_VISIBLE_STATUSES = EnumSet.of(
            RescueStatus.COMPLETED, RescueStatus.AWAITING_PAYMENT, RescueStatus.PAID, RescueStatus.RATED);

    /**
     * Gắn phí sử dụng ứng dụng vào response. {@code commission_rate} đang lưu lẫn 2 đơn vị
     * (0.150 khi nhận đơn / payOS, 15.000 khi thu tiền mặt) nên quy đổi về phần trăm ở đây.
     * Đã PAID thì lấy đúng số đã trừ ví; chưa PAID thì tính dự kiến trên tổng giá trị đơn.
     */
    static void applyCommission(RescueRequestResponse.RescueRequestResponseBuilder b, RescueRequest r, long orderValue) {
        if (!COMMISSION_VISIBLE_STATUSES.contains(r.getStatus())) {
            return;
        }
        double rawRate = 15.0;
        if (r.getCommissionRate() != null && r.getCommissionRate().signum() > 0) {
            rawRate = r.getCommissionRate().doubleValue();
        } else if (r.getGarage() != null && r.getGarage().getCommissionRate() != null
                && r.getGarage().getCommissionRate().signum() > 0) {
            rawRate = r.getGarage().getCommissionRate().doubleValue();
        }
        double percent = rawRate <= 1.0 ? rawRate * 100 : rawRate;
        boolean settled = r.getStatus() == RescueStatus.PAID || r.getStatus() == RescueStatus.RATED;
        long commission = settled && r.getCommissionAmount() != null
                ? r.getCommissionAmount()
                : Math.round(orderValue * percent / 100);
        b.commissionPercent(BigDecimal.valueOf(percent).setScale(1, RoundingMode.HALF_UP).stripTrailingZeros());
        b.commissionAmount(commission);
        b.garageNetAmount(Math.max(0L, orderValue - commission));
    }

    private static BigDecimal avgOf(Double avgStars, Long cnt) {
        if (cnt == null || cnt == 0 || avgStars == null)
            return null;
        return BigDecimal.valueOf(avgStars).setScale(1, RoundingMode.HALF_UP);
    }

    private static Integer countOf(Long cnt) {
        return cnt == null ? 0 : cnt.intValue();
    }

    private String formatVnd(long amount) {
        return String.format("%,dđ", amount).replace(',', '.');
    }

    private String resolveClientDeviceId(String bodyDeviceId, HttpServletRequest req) {
        if (bodyDeviceId != null && !bodyDeviceId.isBlank()) {
            String trimmed = bodyDeviceId.trim();
            return trimmed.length() > 100 ? trimmed.substring(0, 100) : trimmed;
        }
        if (req == null) {
            try {
                org.springframework.web.context.request.RequestAttributes attribs = org.springframework.web.context.request.RequestContextHolder
                        .getRequestAttributes();
                if (attribs instanceof org.springframework.web.context.request.ServletRequestAttributes servletReq) {
                    req = servletReq.getRequest();
                }
            } catch (Exception ignored) {
            }
        }
        if (req != null) {
            String headerDeviceId = req.getHeader("X-Device-Id");
            if (headerDeviceId == null || headerDeviceId.isBlank()) {
                headerDeviceId = req.getHeader("X-Client-Device-Id");
            }
            if (headerDeviceId != null && !headerDeviceId.isBlank()) {
                String trimmed = headerDeviceId.trim();
                return trimmed.length() > 100 ? trimmed.substring(0, 100) : trimmed;
            }
        }
        return extractClientIp(req);
    }

    private String extractClientIp(HttpServletRequest req) {
        if (req == null) {
            try {
                org.springframework.web.context.request.RequestAttributes attribs = org.springframework.web.context.request.RequestContextHolder
                        .getRequestAttributes();
                if (attribs instanceof org.springframework.web.context.request.ServletRequestAttributes servletReq) {
                    req = servletReq.getRequest();
                }
            } catch (Exception ignored) {
            }
        }
        if (req != null) {
            String xfHeader = req.getHeader("X-Forwarded-For");
            if (xfHeader != null && !xfHeader.isBlank()) {
                String ip = xfHeader.split(",")[0].trim();
                return ip.length() > 45 ? ip.substring(0, 45) : ip;
            }
            String xRealIp = req.getHeader("X-Real-IP");
            if (xRealIp != null && !xRealIp.isBlank()) {
                String ip = xRealIp.trim();
                return ip.length() > 45 ? ip.substring(0, 45) : ip;
            }
            String remoteAddr = req.getRemoteAddr();
            if (remoteAddr != null) {
                return remoteAddr.length() > 45 ? remoteAddr.substring(0, 45) : remoteAddr;
            }
        }
        return null;
    }

    @Override
    @Transactional(readOnly = true)
    public CheckDepositStatusResponse checkDepositRequirement(User customer, String deviceId,
            HttpServletRequest httpRequest) {
        String resolvedDeviceId = resolveClientDeviceId(deviceId, httpRequest);
        Long safeCustomerId = customer != null && customer.getId() != null ? customer.getId() : -1L;
        String safeDeviceId = resolvedDeviceId != null && !resolvedDeviceId.isBlank() ? resolvedDeviceId.trim()
                : "__NO_DEVICE_ID__";
        long savedDepositBalance = customer != null && customer.getDepositBalance() != null
                ? customer.getDepositBalance()
                : 0L;

        // Duyệt lịch sử đơn cứu hộ theo Tài khoản HOẶC Mã máy/IP theo trình tự thời
        // gian:
        // - Khi có đủ 2 đơn boom được Admin duyệt (gasCompensationStatus = 'APPROVED')
        // -> Bắt cọc 50.000đ từ đơn thứ 3.
        // - Khi đang trong chế độ bắt cọc: cần hoàn thành thành công đủ 2 đơn có cọc
        // (Đơn 3 & Đơn 4) thì Đơn 5 mới được bỏ cọc.
        // - Nếu trong lúc đang gỡ cọc mà lại tiếp tục bom đơn -> Reset bộ đếm hoàn
        // thành về 0.
        List<RescueRequest> history = rescueRequestRepository.findHistoryByAccountOrDevice(safeCustomerId,
                safeDeviceId);
        int bomCountInCycle = 0;
        boolean inDepositMode = false;
        long completedDepositCount = 0L;
        long totalApprovedBomCount = 0L;

        for (RescueRequest r : history) {
            boolean isApprovedBom = r.getBomReportedAt() != null
                    && "APPROVED".equalsIgnoreCase(r.getGasCompensationStatus());
            if (isApprovedBom) {
                totalApprovedBomCount++;
                bomCountInCycle++;
                if (bomCountInCycle >= 2) {
                    inDepositMode = true;
                    completedDepositCount = 0L;
                }
                continue;
            }

            if (inDepositMode) {
                boolean isCompletedOrder = r.getStatus() == RescueStatus.COMPLETED
                        || r.getStatus() == RescueStatus.PAID
                        || r.getStatus() == RescueStatus.RATED;
                boolean hadDeposit = Boolean.TRUE.equals(r.getDepositRequired())
                        && ("PAID".equalsIgnoreCase(r.getDepositStatus())
                                || "TRANSFERRED_TO_GARAGE".equalsIgnoreCase(r.getDepositStatus()));
                if (isCompletedOrder && hadDeposit) {
                    completedDepositCount++;
                    if (completedDepositCount >= 2) {
                        // Đã hoàn thành thành công Lần 3 và Lần 4 -> Lần 5 bỏ cọc
                        inDepositMode = false;
                        bomCountInCycle = 0;
                        completedDepositCount = 0L;
                    }
                }
            }
        }

        if (!inDepositMode) {
            String msg = totalApprovedBomCount >= 2
                    ? "Bạn đã hoàn thành đủ 2 đơn cọc sau vi phạm (Lần 3 & Lần 4). Hệ thống đã tự động gỡ cọc từ Lần 5 cho tài khoản và thiết bị của bạn."
                    : "Tài khoản và thiết bị đủ điều kiện đặt đơn bình thường.";
            if (savedDepositBalance >= 50000L) {
                msg += " Tài khoản của bạn hiện đang có " + formatVnd(savedDepositBalance)
                        + " tiền cọc bảo lưu, sẽ được tự động trừ vào đơn cứu hộ tiếp theo.";
            }
            return CheckDepositStatusResponse.builder()
                    .depositRequired(false)
                    .depositAmount(0L)
                    .approvedBomCount(totalApprovedBomCount)
                    .completedDepositCount(completedDepositCount)
                    .targetCompletedCount(2)
                    .customerDepositBalance(savedDepositBalance)
                    .message(msg)
                    .build();
        }

        long remainOrders = Math.max(1L, 2L - completedDepositCount);
        long orderNumber = 3L + completedDepositCount;
        String msg;
        if (savedDepositBalance >= 50000L) {
            msg = "Tài khoản hoặc thiết bị từng có " + totalApprovedBomCount + " đơn bom được duyệt. Đơn này (Lần "
                    + orderNumber
                    + ") sẽ tự động dùng 50.000đ tiền cọc bảo lưu sẵn có trong tài khoản của bạn (cần hoàn thành "
                    + remainOrders + " đơn nữa để bỏ cọc từ Lần 5).";
        } else {
            msg = "Tài khoản hoặc thiết bị từng có " + totalApprovedBomCount
                    + " đơn bom được duyệt. Từ Lần 3 bạn cần đặt cọc 50.000đ chi phí di chuyển (Hiện tại: Lần "
                    + orderNumber + ", cần hoàn thành " + remainOrders
                    + " đơn cọc để bỏ cọc từ Lần 5). Tiền cọc do Sàn tạm giữ, sẽ trừ vào hóa đơn và trả đủ về Gara khi hoàn tất.";
        }

        return CheckDepositStatusResponse.builder()
                .depositRequired(true)
                .depositAmount(50000L)
                .approvedBomCount(totalApprovedBomCount)
                .completedDepositCount(completedDepositCount)
                .targetCompletedCount(2)
                .customerDepositBalance(savedDepositBalance)
                .message(msg)
                .build();
    }

    @Override
    @Transactional
    public RescueRequestResponse confirmDepositPayment(User customer, Long requestId) {
        RescueRequest req = requireRequest(requestId);
        if (req.getCustomer() == null || !req.getCustomer().getId().equals(customer.getId())) {
            throw new UnauthorizedException("Bạn không có quyền thao tác trên yêu cầu này");
        }
        if (!Boolean.TRUE.equals(req.getDepositRequired())) {
            throw new BadRequestException("Đơn cứu hộ này không yêu cầu đặt cọc");
        }
        if ("PAID".equals(req.getDepositStatus()) || "TRANSFERRED_TO_GARAGE".equals(req.getDepositStatus())) {
            return toResponse(req);
        }

        req.setDepositStatus("PAID");
        req.setDepositPaidAt(OffsetDateTime.now());

        // Sàn (SystemWallet) tạm giữ 50.000đ tiền cọc của khách hàng
        SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                .orElseGet(() -> {
                    SystemWallet sw = new SystemWallet();
                    sw.setBalance(0L);
                    sw.setTotalCommissionCollected(0L);
                    return systemWalletRepository.save(sw);
                });
        sysWallet.setBalance((sysWallet.getBalance() != null ? sysWallet.getBalance() : 0L) + 50000L);
        systemWalletRepository.save(sysWallet);

        WalletTransaction holdTxn = new WalletTransaction();
        holdTxn.setGarage(req.getGarage());
        holdTxn.setWalletType(WalletType.SYSTEM);
        holdTxn.setType(WalletTxnType.TOPUP);
        holdTxn.setAmount(50000L);
        holdTxn.setBalanceAfter(sysWallet.getBalance());
        holdTxn.setRefType("DEPOSIT_HOLD");
        holdTxn.setRefId(req.getId());
        holdTxn.setDescription("Sàn tạm giữ 50.000đ tiền cọc chống boom đơn #" + req.getCode());
        holdTxn.setCreatedByUser(customer);
        walletTransactionRepository.save(holdTxn);

        recordHistory(req, req.getStatus(), req.getStatus(), customer, ActorType.CUSTOMER,
                "Khách hàng đã thanh toán thành công 50.000đ tiền cọc cứu hộ (Sàn tạm giữ ký quỹ)");
        rescueRequestRepository.save(req);

        // Kích hoạt điều phối tới Gara sau khi đã cọc thành công
        if (req.getStatus() == RescueStatus.SEARCHING || req.getStatus() == RescueStatus.DRAFT) {
            req.setStatus(RescueStatus.SEARCHING);
            if (req.getGarage() != null) {
                dispatchToChosenGarage(req, req.getGarage().getId());
            } else {
                boolean sent = dispatchNextGarage(req);
                if (!sent) {
                    req.setStatus(RescueStatus.NO_GARAGE_FOUND);
                    refundDepositToCustomerWalletIfApplicable(req);
                    recordHistory(req, RescueStatus.SEARCHING, RescueStatus.NO_GARAGE_FOUND, null, ActorType.SYSTEM,
                            "Không tìm thấy gara trong bán kính tối đa " + MAX_RADIUS_KM + "km");
                    rescueNotifier.noGarageFound(req, null);
                } else if (req.getStatus() != RescueStatus.ACCEPTED) {
                    req.setStatus(RescueStatus.PENDING_GARAGE);
                    recordHistory(req, RescueStatus.SEARCHING, RescueStatus.PENDING_GARAGE, null, ActorType.SYSTEM,
                            "Đã gửi lời mời tới gara gần nhất sau khi nộp cọc thành công");
                }
            }
            rescueRequestRepository.save(req);
        }
        return toResponse(req);
    }

    @Override
    @Transactional
    public void transferDepositToGarageIfApplicable(RescueRequest req) {
        if (req != null && Boolean.TRUE.equals(req.getDepositRequired()) && "PAID".equals(req.getDepositStatus())) {
            req.setDepositStatus("TRANSFERRED_TO_GARAGE");

            // 1. Giải ngân 50.000đ từ Ví tổng Hệ Thống (Sàn)
            SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                    .orElseGet(() -> {
                        SystemWallet sw = new SystemWallet();
                        sw.setBalance(0L);
                        sw.setTotalCommissionCollected(0L);
                        return systemWalletRepository.save(sw);
                    });
            sysWallet.setBalance((sysWallet.getBalance() != null ? sysWallet.getBalance() : 0L) - 50000L);
            systemWalletRepository.save(sysWallet);

            Garage garage = req.getGarage();
            WalletTransaction sysReleaseTxn = new WalletTransaction();
            sysReleaseTxn.setGarage(garage);
            sysReleaseTxn.setWalletType(WalletType.SYSTEM);
            sysReleaseTxn.setType(WalletTxnType.ADJUSTMENT);
            sysReleaseTxn.setAmount(-50000L);
            sysReleaseTxn.setBalanceAfter(sysWallet.getBalance());
            sysReleaseTxn.setRefType("DEPOSIT_RELEASE");
            sysReleaseTxn.setRefId(req.getId());
            sysReleaseTxn.setDescription("Sàn giải ngân 50.000đ tiền cọc đơn #" + req.getCode() + " trả đủ về ví Gara");
            walletTransactionRepository.save(sysReleaseTxn);

            // 2. Cộng đủ 50.000đ vào Ví tiền mặt (CASH) của Gara
            if (garage != null) {
                long currentCash = garage.getCashBalance() != null ? garage.getCashBalance() : 0L;
                long newCash = currentCash + 50000L;
                garage.setCashBalance(newCash);
                garageRepository.save(garage);

                WalletTransaction wt = new WalletTransaction();
                wt.setGarage(garage);
                wt.setWalletType(WalletType.CASH);
                wt.setType(WalletTxnType.ORDER_SPLIT_GARAGE);
                wt.setAmount(50000L);
                wt.setBalanceAfter(newCash);
                wt.setRefType("RESCUE_DEPOSIT");
                wt.setRefId(req.getId());
                wt.setDescription(
                        "Cộng 50.000đ tiền cọc của khách hàng đơn #" + req.getCode() + " từ Sàn trả đủ về ví Gara");
                walletTransactionRepository.save(wt);
            }
        }
    }

    private void refundDepositToCustomerWalletIfApplicable(RescueRequest req) {
        if (req != null && Boolean.TRUE.equals(req.getDepositRequired()) && "PAID".equals(req.getDepositStatus())) {
            req.setDepositStatus("REFUNDED_TO_WALLET");

            // Trừ 50.000đ tạm giữ ở Ví tổng Hệ Thống (Sàn) để hoàn vào số dư cọc bảo lưu
            // của tài khoản khách
            SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                    .orElseGet(() -> {
                        SystemWallet sw = new SystemWallet();
                        sw.setBalance(0L);
                        sw.setTotalCommissionCollected(0L);
                        return systemWalletRepository.save(sw);
                    });
            sysWallet.setBalance((sysWallet.getBalance() != null ? sysWallet.getBalance() : 0L) - 50000L);
            systemWalletRepository.save(sysWallet);

            User cust = req.getCustomer();
            if (cust != null) {
                long curBal = cust.getDepositBalance() != null ? cust.getDepositBalance() : 0L;
                cust.setDepositBalance(curBal + 50000L);
                userRepository.save(cust);
                try {
                    notificationService.createNotification(
                            cust,
                            NotificationType.WALLET_TOPUP,
                            "Bảo lưu 50.000đ tiền cọc đơn #" + req.getCode(),
                            "Đơn cứu hộ #" + req.getCode()
                                    + " đã huỷ trước khi Gara xác nhận. Số tiền cọc 50.000đ đã được lưu vào tài khoản của bạn để tự động dùng cho lần cứu hộ tiếp theo.",
                            "WALLET",
                            req.getId());
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void transferDepositCompensationToGarage(RescueRequest req) {
        if (req == null || !Boolean.TRUE.equals(req.getDepositRequired()) || !"PAID".equals(req.getDepositStatus())) {
            return;
        }
        Garage g = req.getGarage();
        if (g == null) {
            req.setDepositStatus("FORFEITED_TO_SYSTEM");
            return;
        }

        long depositAmt = req.getDepositAmount() != null && req.getDepositAmount() > 0 ? req.getDepositAmount() : 50000L;
        req.setDepositStatus("COMPENSATED_TO_GARAGE");

        // 1. Trừ 50.000đ tiền cọc từ Ví tổng Hệ thống (Sàn)
        SystemWallet sysWallet = systemWalletRepository.findFirstByOrderByIdAsc()
                .orElseGet(() -> {
                    SystemWallet sw = new SystemWallet();
                    sw.setBalance(0L);
                    sw.setTotalCommissionCollected(0L);
                    return systemWalletRepository.save(sw);
                });
        long currentSysBal = sysWallet.getBalance() != null ? sysWallet.getBalance() : 0L;
        sysWallet.setBalance(currentSysBal - depositAmt);
        systemWalletRepository.save(sysWallet);

        WalletTransaction sysTxn = new WalletTransaction();
        sysTxn.setGarage(g);
        sysTxn.setWalletType(WalletType.SYSTEM);
        sysTxn.setType(WalletTxnType.COMPENSATION);
        sysTxn.setAmount(-depositAmt);
        sysTxn.setBalanceAfter(sysWallet.getBalance());
        sysTxn.setRefType("DEPOSIT_COMP");
        sysTxn.setRefId(req.getId());
        sysTxn.setDescription("Chuyển " + formatVnd(depositAmt) + " tiền cọc đơn #" + req.getCode() + " bồi thường cho Gara " + (g.getName() != null ? g.getName() : "") + " (Khách huỷ đơn)");
        walletTransactionRepository.save(sysTxn);

        // 2. Cộng 50.000đ tiền cọc vào Ví Tiền Mặt của Gara
        long currentCash = g.getCashBalance() != null ? g.getCashBalance() : 0L;
        long newCash = currentCash + depositAmt;
        g.setCashBalance(newCash);
        garageRepository.save(g);

        WalletTransaction garaTxn = new WalletTransaction();
        garaTxn.setGarage(g);
        garaTxn.setWalletType(WalletType.CASH);
        garaTxn.setType(WalletTxnType.COMPENSATION);
        garaTxn.setAmount(depositAmt);
        garaTxn.setBalanceAfter(newCash);
        garaTxn.setRefType("DEPOSIT_COMP");
        garaTxn.setRefId(req.getId());
        garaTxn.setDescription("Bồi thường " + formatVnd(depositAmt) + " tiền cọc đơn #" + req.getCode() + " do khách huỷ sau khi gán nhân viên");
        walletTransactionRepository.save(garaTxn);

        // 3. Đã bồi thường trọn vẹn từ tiền cọc của khách -> Không tính vào hạn ngạch hỗ trợ xăng xe tháng của hệ thống
        req.setGasCompensationAmount(0L);
        req.setGasCompensationStatus("DEPOSIT_COMPENSATED");

        // 4. Gửi thông báo cho Chủ Gara
        if (g.getOwner() != null) {
            try {
                notificationService.createNotification(
                        g.getOwner(),
                        NotificationType.PAYMENT_RECEIVED,
                        "Nhận " + formatVnd(depositAmt) + " bồi thường cọc đơn #" + req.getCode(),
                        "Khách hàng đã huỷ đơn sau khi Gara gán nhân viên. Hệ thống đã chuyển " + formatVnd(depositAmt) + " tiền cọc của khách vào ví tiền mặt Gara.",
                        "RESCUE_REQUEST",
                        req.getId());
            } catch (Exception ignored) {
            }
        }

        // 5. Gửi thông báo cho Admin
        try {
            for (User admin : userRepository.findByRole(UserRole.ADMIN)) {
                notificationService.createNotification(
                        admin,
                        NotificationType.SYSTEM_WARNING,
                        "Chuyển cọc bồi thường đơn #" + req.getCode(),
                        "Hệ thống đã chuyển " + formatVnd(depositAmt) + " tiền cọc đơn #" + req.getCode() + " cho Gara " + (g.getName() != null ? g.getName() : "") + " do khách huỷ đơn sau khi gán thợ.",
                        "FINANCE",
                        req.getId());
            }
        } catch (Exception ignored) {
        }
    }
}
