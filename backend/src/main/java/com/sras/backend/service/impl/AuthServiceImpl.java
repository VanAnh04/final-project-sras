package com.sras.backend.service.impl;

import com.sras.backend.dto.request.LoginRequest;
import com.sras.backend.dto.request.ResendOtpRequest;
import com.sras.backend.dto.request.RegisterRequest;
import com.sras.backend.dto.request.VerifyOtpRequest;
import com.sras.backend.dto.response.AuthResponse;
import com.sras.backend.entity.AuditLog;
import com.sras.backend.entity.CustomerVehicle;
import com.sras.backend.entity.GarageStaff;
import com.sras.backend.entity.OtpCode;
import com.sras.backend.entity.RefreshToken;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.UserRole;
import com.sras.backend.entity.enums.UserStatus;
import com.sras.backend.entity.enums.VehicleType;
import com.sras.backend.entity.enums.WorkStatus;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.RescueStatus;
import com.sras.backend.exception.BadRequestException;
import com.sras.backend.exception.ResourceNotFoundException;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.AuditLogRepository;
import com.sras.backend.repository.CustomerVehicleRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.OtpCodeRepository;
import com.sras.backend.repository.RefreshTokenRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.UserRepository;
import com.sras.backend.security.JwtService;
import com.sras.backend.service.AuthService;
import com.sras.backend.service.ClerkUserApiClient;
import com.sras.backend.service.SmsService;
import com.sras.backend.util.PhoneUtils;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Random;

@Service
@RequiredArgsConstructor
@Slf4j
public class AuthServiceImpl implements AuthService {

    private final UserRepository userRepository;
    private final OtpCodeRepository otpCodeRepository;
    private final RefreshTokenRepository refreshTokenRepository;
    private final CustomerVehicleRepository customerVehicleRepository;
    private final AuditLogRepository auditLogRepository;
    private final RescueRequestRepository rescueRequestRepository;
    private final GarageRepository garageRepository;
    private final GarageStaffRepository garageStaffRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;
    private final SmsService smsService;
    private final com.sras.backend.service.EmailService emailService;
    private final com.sras.backend.security.ClerkTokenVerifier clerkTokenVerifier;
    private final ClerkUserApiClient clerkUserApiClient;
    private final com.sras.backend.service.FileStorageService fileStorageService;
    private final com.sras.backend.service.NotificationService notificationService;

    private final java.util.Map<String, EmailOtpEntry> emailOtpCache = new java.util.concurrent.ConcurrentHashMap<>();

    private static class EmailOtpEntry {
        final String otp;
        final OffsetDateTime expiresAt;
        int wrongAttempts;

        EmailOtpEntry(String otp, OffsetDateTime expiresAt) {
            this.otp = otp;
            this.expiresAt = expiresAt;
            this.wrongAttempts = 0;
        }
    }

    private final Random random = new Random();

    @Override
    @Transactional
    public void register(RegisterRequest request) {
        if (request.getRole() != UserRole.CUSTOMER && request.getRole() != UserRole.GARAGE_OWNER) {
            throw new BadRequestException("You can only register as CUSTOMER or GARAGE_OWNER");
        }

        boolean hasPhone = request.getPhone() != null && !request.getPhone().trim().isEmpty();
        boolean hasEmail = request.getEmail() != null && !request.getEmail().trim().isEmpty();
        if (!hasPhone && !hasEmail) {
            throw new BadRequestException("Vui lòng cung cấp Số điện thoại hoặc Email để đăng ký.");
        }

        String cleanPhone = hasPhone ? PhoneUtils.normalizeVnPhone(request.getPhone()) : null;
        String cleanEmail = hasEmail ? request.getEmail().trim().toLowerCase() : null;

        if (cleanPhone != null && userRepository.existsByPhoneIn(PhoneUtils.phoneVariants(cleanPhone))) {
            throw new BadRequestException("Số điện thoại này đã được đăng ký trong hệ thống.");
        }

        if (cleanEmail != null && userRepository.existsByEmail(cleanEmail)) {
            throw new BadRequestException("Địa chỉ email này đã được sử dụng bởi một tài khoản khác.");
        }

        User user = new User();
        user.setFullName(request.getFullName());
        user.setPhone(cleanPhone);
        user.setEmail(cleanEmail);
        user.setPasswordHash(passwordEncoder.encode(request.getPassword()));
        user.setRole(request.getRole());
        user.setIsPhoneVerified(cleanPhone == null); // Đăng ký bằng Email thì không cần xác minh SĐT ngay
        user.setStatus(UserStatus.ACTIVE);
        user.setDebtAmount(0L);
        user.setIsBlockedByDebt(false);

        // Tạo avatar mặc định theo tên người dùng (#ea580c)
        String nameForAvatar = (request.getFullName() != null && !request.getFullName().isBlank())
                ? request.getFullName().trim()
                : "User";
        String encodedName = java.net.URLEncoder.encode(nameForAvatar, java.nio.charset.StandardCharsets.UTF_8);
        user.setAvatarUrl("https://ui-avatars.com/api/?name=" + encodedName + "&background=ea580c&color=fff&size=256&bold=true");

        user = userRepository.save(user);

        logAuthAudit(user, "REGISTER", null, "Đăng ký tài khoản (" + user.getRole().name() + ") - " + (user.getPhone() != null ? user.getPhone() : user.getEmail()));

        // Lưu thông tin xe khách hàng vào bảng customer_vehicles nếu có hãng xe
        if (request.getRole() == UserRole.CUSTOMER && request.getVehicleBrand() != null && !request.getVehicleBrand().isBlank()) {
            CustomerVehicle vehicle = new CustomerVehicle();
            vehicle.setCustomer(user);
            vehicle.setBrand(request.getVehicleBrand().trim());
            vehicle.setModel(request.getVehicleModel() != null && !request.getVehicleModel().isBlank() ? request.getVehicleModel().trim() : null);

            // Tự động nhận diện loại phương tiện (Xe máy hoặc Ô tô)
            String brandLower = request.getVehicleBrand().toLowerCase();
            if (brandLower.contains("xe máy") || brandLower.contains("yamaha") || brandLower.contains("wave") || brandLower.contains("sh") || brandLower.contains("vision")) {
                vehicle.setVehicleType(VehicleType.MOTORBIKE);
            } else {
                vehicle.setVehicleType(VehicleType.CAR);
            }

            vehicle.setIsDefault(true);
            customerVehicleRepository.save(vehicle);
        }

        if (cleanPhone != null) {
            generateAndSendOtp(cleanPhone);
        } else {
            sendWelcomeNotification(user);
        }
    }

    private void sendWelcomeNotification(User user) {
        if (notificationService == null || user == null) return;
        try {
            notificationService.createNotification(
                    user,
                    com.sras.backend.entity.enums.NotificationType.WELCOME,
                    "Chào mừng bạn đến với SRAS! 🎉",
                    "Tài khoản của bạn đã được khởi tạo thành công. Chúng tôi luôn sẵn sàng hỗ trợ cứu hộ khẩn cấp 24/7 trên mọi nẻo đường.",
                    "USER",
                    user.getId()
            );
        } catch (Exception e) {
            log.warn("Không thể gửi thông báo chào mừng cho user {}: {}", user.getId(), e.getMessage());
        }
    }

    private void generateAndSendOtp(String phone) {
        if (phone == null || phone.isBlank()) {
            throw new BadRequestException("Số điện thoại không được để trống khi gửi mã OTP");
        }
        String normalizedPhone = PhoneUtils.normalizeVnPhone(phone);
        // Sinh mã OTP 6 chữ số ngẫu nhiên thực tế (100000 - 999999)
        int randomPin = 100000 + new java.security.SecureRandom().nextInt(900000);
        String code = String.valueOf(randomPin);

        OtpCode otpCode = new OtpCode();
        otpCode.setPhone(normalizedPhone);
        otpCode.setCode(code);
        otpCode.setExpiresAt(OffsetDateTime.now().plusMinutes(5));
        otpCodeRepository.saveAndFlush(otpCode);

        smsService.sendOtp(normalizedPhone, code);
    }

    @Override
    @Transactional
    public AuthResponse verifyOtp(VerifyOtpRequest request) {
        String phone = request.getPhone() != null ? PhoneUtils.normalizeVnPhone(request.getPhone()) : "";
        String code = request.getOtpCode() != null ? request.getOtpCode().trim() : "";

        // 1. Tìm bản ghi OTP khớp với phone và code mới nhất
        Optional<OtpCode> optCode = otpCodeRepository.findTopByPhoneAndCodeOrderByCreatedAtDesc(phone, code);
        
        if (optCode.isEmpty()) {
            // Không tìm thấy mã này, kiểm tra bản ghi mới nhất của SĐT để ghi nhận lần nhập sai
            Optional<OtpCode> latestOtp = otpCodeRepository.findTopByPhoneOrderByCreatedAtDesc(phone);
            if (latestOtp.isEmpty()) {
                throw new BadRequestException("Không tìm thấy mã OTP nào cho số điện thoại này");
            }
            OtpCode latest = latestOtp.get();
            if (latest.getLockedUntil() != null && latest.getLockedUntil().isAfter(OffsetDateTime.now())) {
                throw new BadRequestException("Tài khoản tạm khóa do nhập sai quá nhiều lần. Vui lòng thử lại sau.");
            }
            latest.setWrongAttempts(latest.getWrongAttempts() + 1);
            if (latest.getWrongAttempts() >= 3) {
                latest.setLockedUntil(OffsetDateTime.now().plusMinutes(15));
            }
            otpCodeRepository.save(latest);

            if (latest.getWrongAttempts() >= 3) {
                throw new BadRequestException("Nhập sai mã OTP quá 3 lần. Tài khoản tạm khóa 15 phút.");
            }
            throw new BadRequestException("Mã OTP không chính xác");
        }

        OtpCode otpCode = optCode.get();

        if (otpCode.getLockedUntil() != null && otpCode.getLockedUntil().isAfter(OffsetDateTime.now())) {
            throw new BadRequestException("Tài khoản tạm khóa do nhập sai quá nhiều lần. Vui lòng thử lại sau.");
        }

        if (Boolean.TRUE.equals(otpCode.getUsed())) {
            User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone)).orElse(null);
            if (user != null && Boolean.TRUE.equals(user.getIsPhoneVerified())) {
                // Đã xác thực thành công trước đó (do request kép hoặc retry), tiếp tục đăng nhập
                return buildAuthResponse(user);
            }
            throw new BadRequestException("Mã OTP này đã được sử dụng. Vui lòng kiểm tra tin nhắn mới nhất hoặc nhấn 'Gửi lại mã'.");
        }

        if (otpCode.getExpiresAt().isBefore(OffsetDateTime.now())) {
            throw new BadRequestException("Mã OTP đã hết hạn");
        }

        otpCode.setUsed(true);
        otpCodeRepository.save(otpCode);

        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                .orElseThrow(() -> new BadRequestException("User not found"));
        
        boolean wasUnverified = !Boolean.TRUE.equals(user.getIsPhoneVerified());
        user.setIsPhoneVerified(true);
        userRepository.save(user);

        if (wasUnverified) {
            sendWelcomeNotification(user);
        }

        logAuthAudit(user, "VERIFY_OTP_LOGIN", null, "Xác thực OTP thành công, đăng nhập vào hệ thống");

        return buildAuthResponse(user);
    }

    @Override
    @Transactional(noRollbackFor = {com.sras.backend.exception.PhoneNotVerifiedException.class})
    public AuthResponse login(LoginRequest request) {
        // Hỗ trợ đăng nhập bằng phone HOẶC email
        User user;
        if (request.getPhone() != null && !request.getPhone().isBlank()) {
            String normalizedPhone = PhoneUtils.normalizeVnPhone(request.getPhone());
            user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(normalizedPhone))
                    .orElseThrow(() -> new UnauthorizedException("Số điện thoại hoặc mật khẩu không đúng"));
        } else if (request.getEmail() != null && !request.getEmail().isBlank()) {
            user = userRepository.findByEmail(request.getEmail().trim().toLowerCase())
                    .orElseThrow(() -> new UnauthorizedException("Email hoặc mật khẩu không đúng"));
        } else {
            throw new BadRequestException("Vui lòng cung cấp số điện thoại hoặc email");
        }

        if (!passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
            throw new UnauthorizedException("Số điện thoại/email hoặc mật khẩu không đúng");
        }

        if (user.getStatus() != UserStatus.ACTIVE || Boolean.TRUE.equals(user.getIsDeleted())) {
            throw new UnauthorizedException("Tài khoản đã bị khóa hoặc ngừng hoạt động");
        }

        if (user.getPhone() != null && !user.getPhone().isBlank() && !Boolean.TRUE.equals(user.getIsPhoneVerified())) {
            generateAndSendOtp(user.getPhone());
            throw new com.sras.backend.exception.PhoneNotVerifiedException(user.getPhone(), "Số điện thoại chưa được xác minh. Mã OTP mới đã được gửi.");
        }

        user.setLastLoginAt(OffsetDateTime.now());
        userRepository.save(user);

        logAuthAudit(user, "LOGIN", null, "Đăng nhập thành công bằng mật khẩu");

        return buildAuthResponse(user);
    }

    @Override
    @Transactional
    public AuthResponse refreshToken(String token) {
        String hash = hashToken(token);
        RefreshToken refreshToken = refreshTokenRepository.findFirstByTokenHashOrderByCreatedAtDesc(hash)
                .orElseThrow(() -> new UnauthorizedException("Invalid refresh token"));

        if (refreshToken.getRevokedAt() != null) {
            // Grace period (30 giây): Xử lý race condition khi nhiều request đồng thời từ mobile/web cùng gửi refresh token
            if (refreshToken.getRevokedAt().isAfter(OffsetDateTime.now().minusSeconds(30))) {
                User user = refreshToken.getUser();
                if (user.getStatus() != UserStatus.ACTIVE) {
                    refreshTokenRepository.deleteAllByUser(user);
                    throw new UnauthorizedException("Tài khoản đã bị khóa hoặc ngừng hoạt động");
                }
                String userIdentifier = (user.getPhone() != null && !user.getPhone().isBlank()) ? user.getPhone() : user.getEmail();
                String newRawToken = jwtService.generateRefreshToken(userIdentifier);
                RefreshToken newRefreshToken = new RefreshToken();
                newRefreshToken.setUser(user);
                newRefreshToken.setTokenHash(hashToken(newRawToken));
                newRefreshToken.setExpiresAt(OffsetDateTime.now().plusDays(7));
                refreshTokenRepository.save(newRefreshToken);
                return buildAuthResponse(user, newRawToken);
            }
            refreshTokenRepository.deleteAllByUser(refreshToken.getUser());
            throw new UnauthorizedException("Token reuse detected, please login again");
        }

        if (refreshToken.getExpiresAt().isBefore(OffsetDateTime.now())) {
            throw new UnauthorizedException("Refresh token has expired");
        }

        User user = refreshToken.getUser();
        if (user.getStatus() != UserStatus.ACTIVE) {
            refreshTokenRepository.deleteAllByUser(user);
            throw new UnauthorizedException("Tài khoản đã bị khóa hoặc ngừng hoạt động");
        }
        
        refreshToken.setRevokedAt(OffsetDateTime.now());
        
        String userIdentifier = (user.getPhone() != null && !user.getPhone().isBlank()) ? user.getPhone() : user.getEmail();
        String newRawToken = jwtService.generateRefreshToken(userIdentifier);
        RefreshToken newRefreshToken = new RefreshToken();
        newRefreshToken.setUser(user);
        newRefreshToken.setTokenHash(hashToken(newRawToken));
        newRefreshToken.setExpiresAt(OffsetDateTime.now().plusDays(7));
        newRefreshToken = refreshTokenRepository.save(newRefreshToken);
        
        refreshToken.setReplacedBy(newRefreshToken);
        refreshTokenRepository.save(refreshToken);

        return buildAuthResponse(user, newRawToken);
    }

    @Override
    @Transactional
    public void logout(String token) {
        if (token != null && !token.isBlank()) {
            String hash = hashToken(token);
            refreshTokenRepository.findFirstByTokenHashOrderByCreatedAtDesc(hash).ifPresent(rt -> {
                User user = rt.getUser();
                if (user != null) {
                    logAuthAudit(user, "LOGOUT", null, "Đăng xuất tài khoản");
                }
                refreshTokenRepository.deleteAllByUser(user);
            });
        }
    }

    @Override
    @Transactional
    public void resendOtp(ResendOtpRequest request) {
        String phone = PhoneUtils.normalizeVnPhone(request.getPhone());
        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                .orElseThrow(() -> new BadRequestException("Không tìm thấy tài khoản với số điện thoại này"));

        if (user.getIsPhoneVerified()) {
            throw new BadRequestException("Số điện thoại này đã được xác minh");
        }

        generateAndSendOtp(phone);
    }

    @Override
    @Transactional
    public com.sras.backend.dto.response.ClerkExchangeResponse clerkExchange(
            com.sras.backend.dto.request.ClerkExchangeRequest request) {
        // 1. Verify Clerk token (chữ ký + issuer + hạn) → lấy Jwt object
        org.springframework.security.oauth2.jwt.Jwt jwt = clerkTokenVerifier.verifyAndGetJwt(request.getClerkToken());
        String clerkUserId = jwt.getSubject();

        // 2. Lấy email/name/avatar: ưu tiên từ verified claims của Token nếu có, nếu không thì gọi Clerk Backend API
        String tokenEmail = jwt.getClaimAsString("email");
        if (tokenEmail == null || tokenEmail.isBlank()) {
            tokenEmail = jwt.getClaimAsString("primary_email_address");
        }

        ClerkUserApiClient.ClerkUser g = null;
        if (tokenEmail != null && !tokenEmail.isBlank()) {
            String name = jwt.getClaimAsString("name");
            if (name == null || name.isBlank()) {
                String first = jwt.getClaimAsString("first_name");
                String last = jwt.getClaimAsString("last_name");
                name = ((first != null ? first : "") + " " + (last != null ? last : "")).trim();
            }
            if (name.isBlank()) name = "Người dùng Google";
            String pic = jwt.getClaimAsString("picture");
            if (pic == null) pic = jwt.getClaimAsString("image_url");
            g = new ClerkUserApiClient.ClerkUser(tokenEmail, name, pic);
        } else {
            // Lấy email/name/avatar từ Clerk Backend API (đã xác thực). KHÔNG fallback sang email client gửi lên:
            // nếu tin email client thì ai có một Clerk token hợp lệ cũng đăng nhập được tài khoản của email bất kỳ.
            // Gọi Clerk lỗi (kể cả thiếu CLERK_SECRET_KEY) → fetchUser ném UnauthorizedException, báo lỗi luôn.
            g = clerkUserApiClient.fetchUser(clerkUserId);
        }

        if (g == null || g.email() == null || g.email().isBlank()) {
            throw new UnauthorizedException("Tài khoản Google không có email hợp lệ");
        }
        String email = g.email().trim().toLowerCase();

        Optional<User> userOpt = userRepository.findByEmail(email);
        if (userOpt.isPresent()) {
            User user = userOpt.get();
            if (user.getStatus() != UserStatus.ACTIVE) {
                throw new UnauthorizedException("Tài khoản của bạn đã bị khóa hoặc ngừng hoạt động");
            }
            if (g.avatarUrl() != null && (user.getAvatarUrl() == null || user.getAvatarUrl().isEmpty())) {
                user.setAvatarUrl(g.avatarUrl());
            }
            user.setLastLoginAt(OffsetDateTime.now());
            userRepository.save(user);

            logAuthAudit(user, "LOGIN_GOOGLE", null, "Đăng nhập Google thành công (" + email + ")");

            return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                    .exists(true)
                    .isNewUser(false)
                    .email(user.getEmail())
                    .fullName(user.getFullName())
                    .avatarUrl(user.getAvatarUrl())
                    .auth(buildAuthResponse(user))
                    .build();
        }

        // Customer mới qua Google → Tự động tạo tài khoản Customer trực tiếp (tuân thủ Apple Guideline 5.1.1(v) không ép nhập SĐT)
        User newUser = new User();
        newUser.setFullName(g.fullName() != null && !g.fullName().isBlank() ? g.fullName() : "Người dùng Google");
        newUser.setEmail(email);
        newUser.setPhone(null);
        if (g.avatarUrl() != null && !g.avatarUrl().isBlank()) {
            newUser.setAvatarUrl(g.avatarUrl());
        } else {
            String nameForAvatar = (newUser.getFullName() != null && !newUser.getFullName().isBlank())
                    ? newUser.getFullName().trim() : "User";
            String encodedName = java.net.URLEncoder.encode(nameForAvatar, java.nio.charset.StandardCharsets.UTF_8);
            newUser.setAvatarUrl("https://ui-avatars.com/api/?name=" + encodedName + "&background=ea580c&color=fff&size=256&bold=true");
        }
        newUser.setPasswordHash(passwordEncoder.encode(java.util.UUID.randomUUID().toString()));
        newUser.setRole(UserRole.CUSTOMER);
        newUser.setIsPhoneVerified(false);
        newUser.setStatus(UserStatus.ACTIVE);
        newUser.setDebtAmount(0L);
        newUser.setIsBlockedByDebt(false);
        newUser.setLastLoginAt(OffsetDateTime.now());
        newUser = userRepository.save(newUser);
        sendWelcomeNotification(newUser);

        logAuthAudit(newUser, "REGISTER_GOOGLE", null, "Đăng ký tài khoản qua Google (" + email + ")");

        return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                .exists(true)
                .isNewUser(true)
                .email(newUser.getEmail())
                .fullName(newUser.getFullName())
                .avatarUrl(newUser.getAvatarUrl())
                .auth(buildAuthResponse(newUser))
                .build();
    }

    /**
     * Đăng nhập Apple (mobile) qua Clerk — cùng kiểu token-exchange với Google nhưng tách method riêng để không
     * đụng luồng Google. Email chỉ lấy từ Clerk Backend API (đã xác thực), không bao giờ dùng email client gửi:
     * gọi Clerk lỗi thì báo lỗi luôn. Email có thể là địa chỉ ẩn {@code ...@privaterelay.appleid.com}.
     */
    @Override
    @Transactional
    public com.sras.backend.dto.response.ClerkExchangeResponse appleExchange(
            com.sras.backend.dto.request.ClerkExchangeRequest request) {
        String clerkUserId;
        try {
            clerkUserId = clerkTokenVerifier.verifyAndGetUserId(request.getClerkToken());
        } catch (UnauthorizedException e) {
            throw new UnauthorizedException("Phiên đăng nhập Apple không hợp lệ hoặc đã hết hạn");
        }

        ClerkUserApiClient.ClerkUser clerkUser;
        try {
            clerkUser = clerkUserApiClient.fetchUser(clerkUserId);
        } catch (UnauthorizedException e) {
            throw new UnauthorizedException("Không lấy được thông tin tài khoản Apple. Vui lòng thử lại.");
        }
        if (clerkUser.email() == null || clerkUser.email().isBlank()) {
            throw new UnauthorizedException("Tài khoản Apple không có email hợp lệ");
        }
        String email = clerkUser.email().trim().toLowerCase();
        // Apple chỉ gửi tên ở lần cấp quyền đầu → tên hay trống, khi đó ClerkUserApiClient trả tên mặc định của Google
        String fullName = "Người dùng Google".equals(clerkUser.fullName()) ? "Người dùng Apple" : clerkUser.fullName();

        Optional<User> userOpt = userRepository.findByEmail(email);
        if (userOpt.isPresent()) {
            User user = userOpt.get();
            if (user.getStatus() != UserStatus.ACTIVE) {
                throw new UnauthorizedException("Tài khoản của bạn đã bị khóa hoặc ngừng hoạt động");
            }
            if (clerkUser.avatarUrl() != null && (user.getAvatarUrl() == null || user.getAvatarUrl().isEmpty())) {
                user.setAvatarUrl(clerkUser.avatarUrl());
            }
            user.setLastLoginAt(OffsetDateTime.now());
            userRepository.save(user);

            logAuthAudit(user, "LOGIN_APPLE", null, "Đăng nhập Apple thành công (" + email + ")");

            return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                    .exists(true)
                    .isNewUser(false)
                    .email(user.getEmail())
                    .fullName(user.getFullName())
                    .avatarUrl(user.getAvatarUrl())
                    .auth(buildAuthResponse(user))
                    .build();
        }

        // Customer mới qua Apple → Tự động tạo tài khoản Customer trực tiếp (tuân thủ Apple Guideline 5.1.1(v) không ép nhập SĐT)
        User newUser = new User();
        newUser.setFullName(fullName != null && !fullName.isBlank() ? fullName : "Người dùng Apple");
        newUser.setEmail(email);
        newUser.setPhone(null);
        if (clerkUser.avatarUrl() != null && !clerkUser.avatarUrl().isBlank()) {
            newUser.setAvatarUrl(clerkUser.avatarUrl());
        } else {
            String nameForAvatar = (newUser.getFullName() != null && !newUser.getFullName().isBlank())
                    ? newUser.getFullName().trim() : "User";
            String encodedName = java.net.URLEncoder.encode(nameForAvatar, java.nio.charset.StandardCharsets.UTF_8);
            newUser.setAvatarUrl("https://ui-avatars.com/api/?name=" + encodedName + "&background=ea580c&color=fff&size=256&bold=true");
        }
        newUser.setPasswordHash(passwordEncoder.encode(java.util.UUID.randomUUID().toString()));
        newUser.setRole(UserRole.CUSTOMER);
        newUser.setIsPhoneVerified(false);
        newUser.setStatus(UserStatus.ACTIVE);
        newUser.setDebtAmount(0L);
        newUser.setIsBlockedByDebt(false);
        newUser.setLastLoginAt(OffsetDateTime.now());
        newUser = userRepository.save(newUser);
        sendWelcomeNotification(newUser);

        logAuthAudit(newUser, "REGISTER_APPLE", null, "Đăng ký tài khoản qua Apple (" + email + ")");

        return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                .exists(true)
                .isNewUser(true)
                .email(newUser.getEmail())
                .fullName(newUser.getFullName())
                .avatarUrl(newUser.getAvatarUrl())
                .auth(buildAuthResponse(newUser))
                .build();
    }

    @Override
    @Transactional
    public void clerkSendPhoneOtp(com.sras.backend.dto.request.ClerkSendOtpRequest request) {
        io.jsonwebtoken.Claims ticket = parseRegistrationTicketOrThrow(request.getRegistrationToken());
        String email = ticket.getSubject().trim().toLowerCase();
        String phone = PhoneUtils.normalizeVnPhone(request.getPhone());

        if (userRepository.existsByPhoneIn(PhoneUtils.phoneVariants(phone))) {
            throw new BadRequestException("Số điện thoại này đã được sử dụng bởi một tài khoản khác.");
        }
        if (userRepository.existsByEmail(email)) {
            throw new BadRequestException("Email này đã có tài khoản trong hệ thống.");
        }

        generateAndSendOtp(phone);
    }

    @Override
    @Transactional
    public AuthResponse clerkRegisterWithOtp(com.sras.backend.dto.request.ClerkRegisterRequest request) {
        io.jsonwebtoken.Claims ticket = parseRegistrationTicketOrThrow(request.getRegistrationToken());
        String email = ticket.getSubject().trim().toLowerCase();
        String fullName = ticket.get("fullName", String.class);
        String avatarUrl = ticket.get("avatarUrl", String.class);
        // Vé Apple có claim provider=APPLE; vé Google không có claim này
        boolean apple = "APPLE".equals(ticket.get("provider", String.class));
        String phone = PhoneUtils.normalizeVnPhone(request.getPhone());

        if (userRepository.existsByPhoneIn(PhoneUtils.phoneVariants(phone))) {
            throw new BadRequestException("Số điện thoại này đã được sử dụng bởi một tài khoản khác.");
        }
        if (userRepository.existsByEmail(email)) {
            throw new BadRequestException("Email này đã được sử dụng bởi một tài khoản khác.");
        }

        verifyPhoneOtpOrThrow(phone, request.getOtpCode().trim());

        User user = new User();
        user.setFullName(fullName != null && !fullName.isBlank()
                ? fullName
                : (apple ? "Người dùng Apple" : "Người dùng Google"));
        user.setPhone(phone);
        user.setEmail(email);
        if (avatarUrl != null && !avatarUrl.isBlank()) {
            user.setAvatarUrl(avatarUrl);
        } else {
            String nameForAvatar = (user.getFullName() != null && !user.getFullName().isBlank())
                    ? user.getFullName().trim()
                    : "User";
            String encodedName = java.net.URLEncoder.encode(nameForAvatar, java.nio.charset.StandardCharsets.UTF_8);
            user.setAvatarUrl("https://ui-avatars.com/api/?name=" + encodedName + "&background=ea580c&color=fff&size=256&bold=true");
        }
        user.setPasswordHash(passwordEncoder.encode(java.util.UUID.randomUUID().toString()));
        user.setRole(UserRole.CUSTOMER);
        user.setIsPhoneVerified(true);
        user.setStatus(UserStatus.ACTIVE);
        user.setDebtAmount(0L);
        user.setIsBlockedByDebt(false);
        user.setLastLoginAt(OffsetDateTime.now());
        user = userRepository.save(user);
        sendWelcomeNotification(user);

        if (apple) {
            logAuthAudit(user, "REGISTER_APPLE", null, "Đăng ký tài khoản qua Apple (" + email + ") - SĐT: " + phone);
        } else {
            logAuthAudit(user, "REGISTER_GOOGLE", null, "Đăng ký tài khoản qua Google (" + email + ") - SĐT: " + phone);
        }

        return buildAuthResponse(user);
    }

    @Override
    @Transactional
    public com.sras.backend.dto.response.ClerkExchangeResponse googleCheck(
            com.sras.backend.dto.request.GoogleCheckRequest request) {
        String email = request.getEmail().trim().toLowerCase();
        Optional<User> userOpt = userRepository.findByEmail(email);

        if (userOpt.isPresent()) {
            User user = userOpt.get();
            if (user.getStatus() != UserStatus.ACTIVE) {
                throw new UnauthorizedException("Tài khoản của bạn đã bị khóa hoặc ngừng hoạt động");
            }
            if (request.getAvatarUrl() != null && !request.getAvatarUrl().isBlank()
                    && (user.getAvatarUrl() == null || user.getAvatarUrl().isEmpty())) {
                user.setAvatarUrl(request.getAvatarUrl().trim());
            }
            user.setLastLoginAt(OffsetDateTime.now());
            userRepository.save(user);

            logAuthAudit(user, "LOGIN_GOOGLE", null, "Đăng nhập Google thành công (" + email + ")");

            return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                    .exists(true)
                    .isNewUser(false)
                    .email(user.getEmail())
                    .fullName(user.getFullName())
                    .avatarUrl(user.getAvatarUrl())
                    .auth(buildAuthResponse(user))
                    .build();
        }

        return com.sras.backend.dto.response.ClerkExchangeResponse.builder()
                .exists(false)
                .email(email)
                .fullName(request.getFullName())
                .avatarUrl(request.getAvatarUrl())
                .build();
    }

    private io.jsonwebtoken.Claims parseRegistrationTicketOrThrow(String token) {
        try {
            return jwtService.parseRegistrationTicket(token);
        } catch (Exception e) {
            throw new BadRequestException("Vé đăng ký không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập Google lại.");
        }
    }

    /** Kiểm tra OTP số điện thoại (khóa 15' sau 3 lần sai) rồi đánh dấu đã dùng. */
    private void verifyPhoneOtpOrThrow(String phone, String code) {
        OtpCode otpCode = otpCodeRepository.findTopByPhoneOrderByCreatedAtDesc(phone)
                .orElseThrow(() -> new BadRequestException("Không tìm thấy mã OTP cho số điện thoại này"));

        if (otpCode.getLockedUntil() != null && otpCode.getLockedUntil().isAfter(OffsetDateTime.now())) {
            throw new BadRequestException("Tài khoản bị tạm khóa do nhập sai OTP quá nhiều lần. Vui lòng thử lại sau.");
        }
        if (otpCode.getUsed()) {
            throw new BadRequestException("Mã OTP đã được sử dụng");
        }
        if (otpCode.getExpiresAt().isBefore(OffsetDateTime.now())) {
            throw new BadRequestException("Mã OTP đã hết hạn");
        }
        if (!otpCode.getCode().equals(code)) {
            otpCode.setWrongAttempts(otpCode.getWrongAttempts() + 1);
            if (otpCode.getWrongAttempts() >= 3) {
                otpCode.setLockedUntil(OffsetDateTime.now().plusMinutes(15));
            }
            otpCodeRepository.save(otpCode);
            if (otpCode.getWrongAttempts() >= 3) {
                throw new BadRequestException("Nhập sai mã OTP quá 3 lần. Vui lòng thử lại sau 15 phút.");
            }
            throw new BadRequestException("Mã OTP không chính xác");
        }
        otpCode.setUsed(true);
        otpCodeRepository.save(otpCode);
    }

    private AuthResponse buildAuthResponse(User user) {
        String userIdentifier = (user.getPhone() != null && !user.getPhone().isBlank()) ? user.getPhone() : user.getEmail();
        String rawRefreshToken = jwtService.generateRefreshToken(userIdentifier);
        RefreshToken rt = new RefreshToken();
        rt.setUser(user);
        rt.setTokenHash(hashToken(rawRefreshToken));
        rt.setExpiresAt(OffsetDateTime.now().plusDays(7));
        refreshTokenRepository.save(rt);

        return buildAuthResponse(user, rawRefreshToken);
    }

    private AuthResponse buildAuthResponse(User user, String rawRefreshToken) {
        String userIdentifier = (user.getPhone() != null && !user.getPhone().isBlank()) ? user.getPhone() : user.getEmail();
        String accessToken = jwtService.generateToken(userIdentifier, List.of("ROLE_" + user.getRole().name()));
        
        AuthResponse.UserDetails userDetails = AuthResponse.UserDetails.builder()
                .id(user.getId())
                .fullName(user.getFullName())
                .phone(user.getPhone())
                .email(user.getEmail())
                .avatarUrl(user.getAvatarUrl())
                .role(user.getRole())
                .isPhoneVerified(user.getIsPhoneVerified())
                .build();

        return AuthResponse.builder()
                .accessToken(accessToken)
                .refreshToken(rawRefreshToken)
                .user(userDetails)
                .build();
    }

    private String hashToken(String token) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] encodedhash = digest.digest(token.getBytes(StandardCharsets.UTF_8));
            StringBuilder hexString = new StringBuilder(2 * encodedhash.length);
            for (byte b : encodedhash) {
                String hex = Integer.toHexString(0xff & b);
                if (hex.length() == 1) {
                    hexString.append('0');
                }
                hexString.append(hex);
            }
            return hexString.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new RuntimeException("SHA-256 algorithm not found", e);
        }
    }

    private String getClientIp() {
        try {
            org.springframework.web.context.request.RequestAttributes attribs =
                    org.springframework.web.context.request.RequestContextHolder.getRequestAttributes();
            if (attribs instanceof org.springframework.web.context.request.ServletRequestAttributes servletReq) {
                jakarta.servlet.http.HttpServletRequest req = servletReq.getRequest();
                String xfHeader = req.getHeader("X-Forwarded-For");
                if (xfHeader != null && !xfHeader.isBlank()) {
                    return xfHeader.split(",")[0].trim();
                }
                return req.getRemoteAddr();
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void logAuthAudit(User actorUser, String action, String beforeValue, String afterValue) {
        try {
            AuditLog auditLog = new AuditLog();
            auditLog.setActorUser(actorUser);
            auditLog.setAction(action);
            auditLog.setEntityType("users");
            auditLog.setEntityId(actorUser != null ? actorUser.getId() : 0L);
            auditLog.setBeforeValue(beforeValue);
            auditLog.setAfterValue(afterValue);
            auditLog.setIpAddress(getClientIp());
            auditLogRepository.save(auditLog);
        } catch (Exception e) {
            log.error("Failed to save auth audit log: action={}, userId={}", action, actorUser != null ? actorUser.getId() : null, e);
        }
    }

    @Override
    public void sendEmailOtp(com.sras.backend.dto.request.SendEmailOtpRequest request) {
        String email = request.getEmail().trim().toLowerCase();
        
        // Sinh mã OTP 6 chữ số ngẫu nhiên
        int randomPin = 100000 + new java.security.SecureRandom().nextInt(900000);
        String code = String.valueOf(randomPin);

        // Lưu vào cache
        emailOtpCache.put(email, new EmailOtpEntry(code, OffsetDateTime.now().plusMinutes(5)));

        // Gửi email thực tế qua EmailService
        emailService.sendOtpEmail(email, code);
    }

    @Override
    public void verifyEmailOtp(com.sras.backend.dto.request.VerifyEmailOtpRequest request) {
        String email = request.getEmail().trim().toLowerCase();
        EmailOtpEntry entry = emailOtpCache.get(email);

        if (entry == null) {
            throw new BadRequestException("Không tìm thấy yêu cầu gửi mã OTP cho email này hoặc mã đã hết hạn.");
        }

        if (entry.expiresAt.isBefore(OffsetDateTime.now())) {
            emailOtpCache.remove(email);
            throw new BadRequestException("Mã xác thực OTP đã hết hạn. Vui lòng yêu cầu gửi lại mã mới.");
        }

        if (!entry.otp.equals(request.getOtp().trim())) {
            entry.wrongAttempts++;
            if (entry.wrongAttempts >= 5) {
                emailOtpCache.remove(email);
                throw new BadRequestException("Bạn đã nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu gửi mã mới.");
            }
            throw new BadRequestException("Mã xác thực OTP không chính xác.");
        }

        // OTP đúng -> Xóa khỏi cache
        emailOtpCache.remove(email);
    }

    @Override
    @Transactional
    public void sendPhoneLinkOtp(String principal, com.sras.backend.dto.request.SendPhoneOtpRequest request) {
        User user = userRepository.findByIdentifier(principal)
                .orElseThrow(() -> new UnauthorizedException("Vui lòng đăng nhập để tiếp tục"));

        String phone = PhoneUtils.normalizeVnPhone(request.getPhone());
        Optional<User> existing = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone));
        if (existing.isPresent() && !existing.get().getId().equals(user.getId())) {
            throw new BadRequestException("Số điện thoại này đã được sử dụng bởi một tài khoản khác.");
        }

        generateAndSendOtp(phone);
    }

    @Override
    @Transactional
    public AuthResponse.UserDetails verifyPhoneLinkOtp(String principal, com.sras.backend.dto.request.VerifyPhoneOtpRequest request) {
        User user = userRepository.findByIdentifier(principal)
                .orElseThrow(() -> new UnauthorizedException("Vui lòng đăng nhập để tiếp tục"));

        String phone = PhoneUtils.normalizeVnPhone(request.getPhone());
        Optional<User> existing = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone));
        if (existing.isPresent() && !existing.get().getId().equals(user.getId())) {
            throw new BadRequestException("Số điện thoại này đã được sử dụng bởi một tài khoản khác.");
        }

        verifyPhoneOtpOrThrow(phone, request.getOtpCode().trim());

        user.setPhone(phone);
        user.setIsPhoneVerified(true);
        user.setContactChangedAt(OffsetDateTime.now());
        user = userRepository.save(user);

        logAuthAudit(user, "LINK_PHONE", null, "Xác thực và liên kết số điện thoại thành công (" + phone + ")");

        return AuthResponse.UserDetails.builder()
                .id(user.getId())
                .fullName(user.getFullName())
                .phone(user.getPhone())
                .email(user.getEmail())
                .avatarUrl(user.getAvatarUrl())
                .role(user.getRole())
                .isPhoneVerified(user.getIsPhoneVerified())
                .build();
    }

    @Override
    @Transactional
    public AuthResponse.UserDetails updateProfile(String principal, com.sras.backend.dto.request.UpdateProfileRequest request) {
        // Chỉ sửa được hồ sơ của chính mình — không tin userId/phone trong body.
        User user = userRepository.findByIdentifier(principal)
                .orElseThrow(() -> new UnauthorizedException("Không tìm thấy thông tin tài khoản người dùng"));

        // Cập nhật họ tên
        if (request.getFullName() != null && !request.getFullName().isBlank()) {
            user.setFullName(request.getFullName().trim());
        }

        // Cập nhật số điện thoại nếu thay đổi
        boolean phoneChanged = false;
        if (request.getPhone() != null && !request.getPhone().isBlank()) {
            String newPhone = PhoneUtils.normalizeVnPhone(request.getPhone());
            if (!newPhone.equals(user.getPhone())) {
                Optional<User> existingPhoneUser = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(newPhone));
                if (existingPhoneUser.isPresent() && !existingPhoneUser.get().getId().equals(user.getId())) {
                    throw new BadRequestException("Số điện thoại này đã được sử dụng bởi một tài khoản khác.");
                }
                user.setPhone(newPhone);
                user.setContactChangedAt(OffsetDateTime.now());
                phoneChanged = true;
            }
        }

        // Cập nhật email nếu có
        if (request.getEmail() != null && !request.getEmail().isBlank()) {
            String newEmail = request.getEmail().trim().toLowerCase();
            if (!newEmail.equals(user.getEmail())) {
                if (userRepository.existsByEmail(newEmail)) {
                    throw new BadRequestException("Địa chỉ email này đã được sử dụng bởi một tài khoản khác.");
                }
                user.setEmail(newEmail);
                user.setContactChangedAt(OffsetDateTime.now());
            }
        }

        // Cập nhật avatar nếu có
        if (request.getAvatarUrl() != null && !request.getAvatarUrl().isBlank()) {
            user.setAvatarUrl(fileStorageService.storeBase64OrKeepUrl(request.getAvatarUrl().trim()));
        }

        user = userRepository.save(user);
        if (phoneChanged) {
            final String updatedPhone = user.getPhone();
            garageRepository.findByOwner(user).ifPresent(g -> {
                g.setPhone(updatedPhone);
                garageRepository.save(g);
            });
        }
        logAuthAudit(user, "UPDATE_PROFILE", null, "Cập nhật thông tin hồ sơ tài khoản");

        return AuthResponse.UserDetails.builder()
                .id(user.getId())
                .fullName(user.getFullName())
                .phone(user.getPhone())
                .email(user.getEmail())
                .avatarUrl(user.getAvatarUrl())
                .role(user.getRole())
                .isPhoneVerified(user.getIsPhoneVerified())
                .build();
    }

    @Override
    @Transactional
    public void forgotPasswordSendOtp(com.sras.backend.dto.request.ForgotPasswordSendOtpRequest request) {
        String identifier = request.getIdentifier().trim();
        boolean isEmail = identifier.contains("@");

        if (isEmail) {
            String email = identifier.toLowerCase();
            User user = userRepository.findByEmail(email)
                    .orElseThrow(() -> new BadRequestException("Không tìm thấy tài khoản với email: " + email));

            if (user.getStatus() != UserStatus.ACTIVE) {
                throw new BadRequestException("Tài khoản của bạn đã bị khóa hoặc ngừng hoạt động.");
            }

            int randomPin = 100000 + new java.security.SecureRandom().nextInt(900000);
            String code = String.valueOf(randomPin);

            emailOtpCache.put(email, new EmailOtpEntry(code, OffsetDateTime.now().plusMinutes(5)));
            emailService.sendOtpEmail(email, code);
        } else {
            String phone = PhoneUtils.normalizeVnPhone(identifier);
            User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                    .orElseThrow(() -> new BadRequestException("Không tìm thấy tài khoản với số điện thoại: " + phone));

            if (user.getStatus() != UserStatus.ACTIVE || Boolean.TRUE.equals(user.getIsDeleted())) {
                throw new BadRequestException("Tài khoản của bạn đã bị khóa hoặc ngừng hoạt động.");
            }

            generateAndSendOtp(phone);
        }
    }

    @Override
    public void forgotPasswordVerifyOtp(com.sras.backend.dto.request.ForgotPasswordVerifyOtpRequest request) {
        String identifier = request.getIdentifier().trim();
        String otp = request.getOtp().trim();
        boolean isEmail = identifier.contains("@");

        if (isEmail) {
            String email = identifier.toLowerCase();
            EmailOtpEntry entry = emailOtpCache.get(email);
            if (entry == null) {
                throw new BadRequestException("Không tìm thấy yêu cầu xác thực OTP cho email này hoặc mã đã hết hạn.");
            }
            if (entry.expiresAt.isBefore(OffsetDateTime.now())) {
                emailOtpCache.remove(email);
                throw new BadRequestException("Mã OTP đã hết hạn. Vui lòng yêu cầu gửi lại mã mới.");
            }
            if (!entry.otp.equals(otp)) {
                entry.wrongAttempts++;
                if (entry.wrongAttempts >= 5) {
                    emailOtpCache.remove(email);
                    throw new BadRequestException("Nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu gửi lại mã mới.");
                }
                throw new BadRequestException("Mã xác thực OTP không chính xác.");
            }
        } else {
            String phone = PhoneUtils.normalizeVnPhone(identifier);
            Optional<OtpCode> optCode = otpCodeRepository.findTopByPhoneOrderByCreatedAtDesc(phone);
            if (optCode.isEmpty()) {
                throw new BadRequestException("Không tìm thấy mã OTP cho số điện thoại này");
            }
            OtpCode otpCode = optCode.get();
            if (otpCode.getLockedUntil() != null && otpCode.getLockedUntil().isAfter(OffsetDateTime.now())) {
                throw new BadRequestException("Tài khoản bị tạm khóa do nhập sai OTP nhiều lần. Vui lòng thử lại sau 15 phút.");
            }
            if (otpCode.getUsed()) {
                throw new BadRequestException("Mã OTP này đã được sử dụng");
            }
            if (otpCode.getExpiresAt().isBefore(OffsetDateTime.now())) {
                throw new BadRequestException("Mã OTP đã hết hạn");
            }
            if (!otpCode.getCode().equals(otp)) {
                otpCode.setWrongAttempts(otpCode.getWrongAttempts() + 1);
                if (otpCode.getWrongAttempts() >= 3) {
                    otpCode.setLockedUntil(OffsetDateTime.now().plusMinutes(15));
                }
                otpCodeRepository.save(otpCode);
                if (otpCode.getWrongAttempts() >= 3) {
                    throw new BadRequestException("Nhập sai mã OTP quá 3 lần. Vui lòng thử lại sau 15 phút.");
                }
                throw new BadRequestException("Mã OTP không chính xác");
            }
        }
    }

    @Override
    @Transactional
    public void forgotPasswordReset(com.sras.backend.dto.request.ForgotPasswordResetRequest request) {
        String identifier = request.getIdentifier().trim();
        String otp = request.getOtp().trim();
        String newPassword = request.getNewPassword().trim();
        boolean isEmail = identifier.contains("@");

        if (newPassword.length() < 6) {
            throw new BadRequestException("Mật khẩu mới phải có ít nhất 6 ký tự");
        }

        User user;
        if (isEmail) {
            String email = identifier.toLowerCase();
            EmailOtpEntry entry = emailOtpCache.get(email);
            if (entry == null || !entry.otp.equals(otp)) {
                throw new BadRequestException("Mã xác thực OTP không hợp lệ hoặc đã hết hạn.");
            }
            if (entry.expiresAt.isBefore(OffsetDateTime.now())) {
                emailOtpCache.remove(email);
                throw new BadRequestException("Mã OTP đã hết hạn.");
            }
            emailOtpCache.remove(email);

            user = userRepository.findByEmail(email)
                    .orElseThrow(() -> new BadRequestException("Không tìm thấy tài khoản với email: " + email));
        } else {
            String phone = PhoneUtils.normalizeVnPhone(identifier);
            Optional<OtpCode> optCode = otpCodeRepository.findTopByPhoneOrderByCreatedAtDesc(phone);
            if (optCode.isEmpty()) {
                throw new BadRequestException("Không tìm thấy mã OTP cho số điện thoại này");
            }
            OtpCode otpCode = optCode.get();
            if (otpCode.getUsed()) {
                throw new BadRequestException("Mã OTP này đã được sử dụng");
            }
            if (otpCode.getExpiresAt().isBefore(OffsetDateTime.now())) {
                throw new BadRequestException("Mã OTP đã hết hạn");
            }
            if (!otpCode.getCode().equals(otp)) {
                throw new BadRequestException("Mã OTP không chính xác");
            }

            otpCode.setUsed(true);
            otpCodeRepository.save(otpCode);

            user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                    .orElseThrow(() -> new BadRequestException("Không tìm thấy tài khoản với số điện thoại: " + phone));
        }

        user.setPasswordHash(passwordEncoder.encode(newPassword));
        userRepository.save(user);

        logAuthAudit(user, "RESET_PASSWORD", null, "Đặt lại mật khẩu thành công qua mã OTP");

        // Hủy toàn bộ refresh token cũ để đảm bảo an toàn
        refreshTokenRepository.deleteAllByUser(user);
    }

    @Override
    @Transactional(readOnly = true)
    public AuthResponse.UserDetails getCurrentUserProfile(String phone) {
        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                .orElseThrow(() -> new UnauthorizedException("Không tìm thấy người dùng"));
        if (user.getStatus() != UserStatus.ACTIVE || Boolean.TRUE.equals(user.getIsDeleted())) {
            throw new UnauthorizedException("Tài khoản đã bị khóa hoặc ngừng hoạt động");
        }
        return AuthResponse.UserDetails.builder()
                .id(user.getId())
                .fullName(user.getFullName())
                .phone(user.getPhone())
                .email(user.getEmail())
                .avatarUrl(user.getAvatarUrl())
                .role(user.getRole())
                .isPhoneVerified(user.getIsPhoneVerified())
                .build();
    }

    @Override
    @Transactional
    public AuthResponse syncRole(String phone) {
        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(phone))
                .orElseThrow(() -> new UnauthorizedException("Không tìm thấy người dùng"));
        if (user.getStatus() != UserStatus.ACTIVE || Boolean.TRUE.equals(user.getIsDeleted())) {
            throw new UnauthorizedException("Tài khoản đã bị khóa hoặc ngừng hoạt động");
        }
        String userIdentifier = (user.getPhone() != null && !user.getPhone().isBlank()) ? user.getPhone() : user.getEmail();
        String rawRefreshToken = jwtService.generateRefreshToken(userIdentifier);
        RefreshToken rt = new RefreshToken();
        rt.setUser(user);
        rt.setTokenHash(hashToken(rawRefreshToken));
        rt.setExpiresAt(OffsetDateTime.now().plusDays(7));
        refreshTokenRepository.save(rt);
        return buildAuthResponse(user, rawRefreshToken);
    }

    @Override
    @Transactional
    public void changePassword(String identifier, com.sras.backend.dto.request.ChangePasswordRequest request) {
        if (identifier == null || identifier.isBlank()) {
            throw new UnauthorizedException("Vui lòng đăng nhập để thực hiện đổi mật khẩu");
        }

        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(identifier))
                .orElseGet(() -> userRepository.findByEmail(identifier.trim().toLowerCase())
                        .orElseThrow(() -> new BadRequestException("Không tìm thấy thông tin tài khoản người dùng")));

        if (request.getNewPassword() == null || request.getNewPassword().trim().length() < 6) {
            throw new BadRequestException("Mật khẩu mới phải có ít nhất 6 ký tự");
        }

        if (request.getCurrentPassword() != null && !request.getCurrentPassword().isBlank()) {
            if (!passwordEncoder.matches(request.getCurrentPassword(), user.getPasswordHash())) {
                throw new BadRequestException("Mật khẩu hiện tại không chính xác");
            }
        }

        user.setPasswordHash(passwordEncoder.encode(request.getNewPassword().trim()));
        userRepository.save(user);

        // Thu hồi toàn bộ refresh token cũ để bảo vệ tài khoản
        try {
            refreshTokenRepository.deleteAllByUser(user);
        } catch (Exception e) {
            log.warn("Lỗi thu hồi token cũ khi đổi mật khẩu: {}", e.getMessage());
        }
    }

    @Override
    @Transactional
    public void deleteAccount(String identifier) {
        if (identifier == null || identifier.isBlank()) {
            throw new UnauthorizedException("Vui lòng đăng nhập để thực hiện xóa tài khoản");
        }

        User user = userRepository.findFirstByPhoneIn(PhoneUtils.phoneVariants(identifier))
                .or(() -> userRepository.findByEmail(identifier.trim().toLowerCase()))
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy thông tin tài khoản"));

        if (user.getDebtAmount() != null && user.getDebtAmount() > 0) {
            throw new BadRequestException("Tài khoản đang có khoản nợ " + user.getDebtAmount() + "đ chưa thanh toán. Vui lòng thanh toán trước khi xóa tài khoản.");
        }

        // 1. Kiểm tra đơn hàng đang hoạt động của khách hàng
        boolean hasActiveRequests = rescueRequestRepository.findByCustomerAndIsDeletedFalseOrderByCreatedAtDesc(user)
                .stream()
                .anyMatch(r -> r.getStatus() != RescueStatus.PAID 
                        && r.getStatus() != RescueStatus.RATED 
                        && r.getStatus() != RescueStatus.CANCELLED 
                        && r.getStatus() != RescueStatus.DECLINED
                        && r.getStatus() != RescueStatus.NO_GARAGE_FOUND);
        if (hasActiveRequests) {
            throw new BadRequestException("Bạn đang có đơn cứu hộ chưa hoàn tất. Không thể xóa tài khoản lúc này.");
        }

        // 2. Nếu là chủ gara: kiểm tra các đơn của gara và ngừng hoạt động gara
        if (user.getRole() == UserRole.GARAGE_OWNER) {
            garageRepository.findByOwner(user).ifPresent(garage -> {
                boolean hasOngoingJobs = rescueRequestRepository.findByGarageAndIsDeletedFalseOrderByCreatedAtDesc(garage)
                        .stream()
                        .anyMatch(r -> r.getStatus() != RescueStatus.PAID 
                                && r.getStatus() != RescueStatus.RATED 
                                && r.getStatus() != RescueStatus.CANCELLED 
                                && r.getStatus() != RescueStatus.DECLINED
                                && r.getStatus() != RescueStatus.NO_GARAGE_FOUND);
                if (hasOngoingJobs) {
                    throw new BadRequestException("Gara của bạn đang có đơn cứu hộ đang thực hiện. Không thể xóa tài khoản lúc này.");
                }
                garage.setIsDeleted(true);
                garage.setIsOnline(false);
                garage.setStatus(GarageStatus.SUSPENDED);
                garageRepository.save(garage);
            });
        }

        // 3. Nếu là thợ cứu hộ: kiểm tra đơn đang thực hiện / chờ thanh toán rồi mới ngừng hoạt động thợ
        if (user.getRole() == UserRole.GARAGE_STAFF) {
            List<GarageStaff> staffs = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(user);
            if (!staffs.isEmpty()) {
                List<RescueStatus> ongoingStaffStatuses = List.of(
                        RescueStatus.ASSIGNED, RescueStatus.EN_ROUTE, RescueStatus.ARRIVED,
                        RescueStatus.DIAGNOSED, RescueStatus.REPAIRING_ONSITE, RescueStatus.TOWING,
                        RescueStatus.TOW_TO_GARAGE, RescueStatus.COMPLETED, RescueStatus.AWAITING_PAYMENT);
                boolean hasBusyStaff = staffs.stream().anyMatch(s -> s.getStatus() == WorkStatus.BUSY);
                boolean hasOngoingStaffJobs = rescueRequestRepository.existsByStaffInAndIsDeletedFalseAndStatusIn(
                        staffs, ongoingStaffStatuses);
                if (hasBusyStaff || hasOngoingStaffJobs) {
                    throw new BadRequestException("Bạn đang có đơn cứu hộ chưa hoàn tất hoặc chờ thanh toán. Không thể xóa tài khoản lúc này.");
                }
                for (GarageStaff staff : staffs) {
                    staff.setIsDeleted(true);
                    staff.setIsActive(false);
                }
                garageStaffRepository.saveAll(staffs);
            }
        }

        // 4. Thu hồi toàn bộ refresh token
        try {
            refreshTokenRepository.deleteAllByUser(user);
        } catch (Exception e) {
            log.warn("Lỗi xóa refresh tokens khi xóa tài khoản: {}", e.getMessage());
        }

        // 5. Giải phóng Phone và Email để người dùng có thể đăng ký lại sau này (tránh unique index violation)
        long userId = user.getId();
        user.setPhone("DEL_" + userId);
        if (user.getEmail() != null && !user.getEmail().isBlank()) {
            String archivedEmail = "del_" + userId + "_" + user.getEmail();
            if (archivedEmail.length() > 150) {
                archivedEmail = archivedEmail.substring(0, 150);
            }
            user.setEmail(archivedEmail);
        }

        user.setIsDeleted(true);
        user.setStatus(UserStatus.LOCKED);
        userRepository.save(user);

        log.info("[DeleteAccount] Đã xóa vĩnh viễn tài khoản user id={}, identifier={}", userId, identifier);
    }
}
