package com.sras.backend.service.impl;

import com.sras.backend.dto.request.AddRepairItemRequest;
import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.entity.*;
import com.sras.backend.entity.enums.*;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.*;
import com.sras.backend.service.InventoryService;
import com.sras.backend.service.NotificationService;
import com.sras.backend.service.RescuePricingConfigService;
import com.sras.backend.service.RoutingService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * Quyền "phía gara" trên một đơn (business-rules §1): chỉ chủ gara đã nhận đơn hoặc nhân viên được gán.
 * Hồi quy cho DFID001 (nhân viên không được gán / gara khác), DFID002 (khách tự thu tiền mặt, tự đổi trạng thái)
 * và DFID004 (gửi trạng thái trùng thì bỏ qua kiểm quyền, lộ SĐT khách).
 */
@ExtendWith(MockitoExtension.class)
class GarageSideAccessTest {

    @Mock private RescueRequestRepository rescueRequestRepository;
    @Mock private DispatchOfferRepository dispatchOfferRepository;
    @Mock private RescueStatusHistoryRepository statusHistoryRepository;
    @Mock private RescueRequestPhotoRepository photoRepository;
    @Mock private GarageRepository garageRepository;
    @Mock private GarageStaffRepository garageStaffRepository;
    @Mock private RescueVehicleRepository rescueVehicleRepository;
    @Mock private CustomerVehicleRepository customerVehicleRepository;
    @Mock private RatingRepository ratingRepository;
    @Mock private RescueRequestItemRepository rescueRequestItemRepository;
    @Mock private ServiceRepository serviceRepository;
    @Mock private RescuePricingConfigService pricingConfigService;
    @Mock private RoutingService routingService;
    @Mock private NotificationService notificationService;
    @Mock private WalletTransactionRepository walletTransactionRepository;
    @Mock private SystemWalletRepository systemWalletRepository;
    @Mock private UserRepository userRepository;
    @Mock private ComplaintRepository complaintRepository;
    @Mock private RescuePricingConfigRepository rescuePricingConfigRepository;
    @Mock private LocationTrackRepository locationTrackRepository;
    @Mock private PaymentRepository paymentRepository;
    @Mock private RescueNotifier rescueNotifier;
    @Mock private InventoryService inventoryService;

    @InjectMocks
    private RescueRequestServiceImpl service;

    private User customer;
    private User owner;
    private User assignedStaffUser;
    private User sameGarageStaffUser;
    private User otherGarageOwner;
    private Garage garage;
    private RescueRequest request;

    @BeforeEach
    void setUp() {
        customer = user(10L, UserRole.CUSTOMER);
        owner = user(20L, UserRole.GARAGE_OWNER);
        assignedStaffUser = user(30L, UserRole.GARAGE_STAFF);
        sameGarageStaffUser = user(31L, UserRole.GARAGE_STAFF);
        otherGarageOwner = user(40L, UserRole.GARAGE_OWNER);

        garage = new Garage();
        garage.setId(100L);
        garage.setName("Gara A");
        garage.setOwner(owner);
        garage.setCreditBalance(1_000_000L);

        Garage otherGarage = new Garage();
        otherGarage.setId(200L);
        otherGarage.setOwner(otherGarageOwner);

        GarageStaff assigned = new GarageStaff();
        assigned.setId(300L);
        assigned.setUser(assignedStaffUser);
        assigned.setGarage(garage);

        request = new RescueRequest();
        request.setId(1001L);
        request.setCustomer(customer);
        request.setGarage(garage);
        request.setStaff(assigned);
        request.setStatus(RescueStatus.TOWING);
        request.setQuoteType("TOW");
        request.setRescueFee(30_000L);
        request.setTowingFee(150_000L);
        request.setServiceFee(450_000L);
        request.setTotalAmount(630_000L);
        request.setCommissionRate(new BigDecimal("0.15"));

        lenient().when(rescueRequestRepository.findByIdAndIsDeletedFalse(1001L)).thenReturn(Optional.of(request));
        lenient().when(photoRepository.findByRequestIdIn(anyList())).thenReturn(new ArrayList<>());
        lenient().when(garageRepository.findByOwner(owner)).thenReturn(Optional.of(garage));
        lenient().when(garageRepository.findByOwner(otherGarageOwner)).thenReturn(Optional.of(otherGarage));
    }

    private static User user(Long id, UserRole role) {
        User u = new User();
        u.setId(id);
        u.setRole(role);
        u.setFullName("U" + id);
        return u;
    }

    private void assertNothingWritten() {
        verify(rescueRequestRepository, never()).save(any());
        verify(statusHistoryRepository, never()).save(any());
        verify(garageRepository, never()).save(any());
    }

    // ───────────── DFID002: khách của đơn không được làm thay phía gara ─────────────

    @Test
    @DisplayName("Khách tự xác nhận đã trả tiền mặt → bị chặn, đơn không PAID, ví gara không bị trừ hoa hồng")
    void customerCannotConfirmCash() {
        request.setStatus(RescueStatus.COMPLETED);

        assertThrows(UnauthorizedException.class, () -> service.confirmCashPaid(customer, 1001L));

        assertEquals(RescueStatus.COMPLETED, request.getStatus());
        assertEquals(1_000_000L, garage.getCreditBalance());
        assertNotEquals(Boolean.TRUE, request.getCashSettled());
        assertNothingWritten();
    }

    @Test
    @DisplayName("Khách tự bấm 'đã về xưởng' khi đang kéo → bị chặn, nhân viên vẫn giữ đơn")
    void customerCannotMarkTowToGarage() {
        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(customer, 1001L, RescueStatus.TOW_TO_GARAGE));

        assertEquals(RescueStatus.TOWING, request.getStatus());
        verify(garageStaffRepository, never()).save(any());
        assertNothingWritten();
    }

    @Test
    @DisplayName("Khách không tự chuyển DIAGNOSED → REPAIRING_ONSITE qua /status (phải duyệt bằng /accept-quote)")
    void customerCannotAdvanceFromDiagnosed() {
        request.setStatus(RescueStatus.DIAGNOSED);
        request.setQuoteStatus("PENDING");

        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(customer, 1001L, RescueStatus.REPAIRING_ONSITE));

        assertEquals(RescueStatus.DIAGNOSED, request.getStatus());
        assertEquals("PENDING", request.getQuoteStatus());
        assertNothingWritten();
    }

    @Test
    @DisplayName("Khách tự thêm hạng mục sửa chữa → bị chặn")
    void customerCannotAddRepairItem() {
        AddRepairItemRequest dto = new AddRepairItemRequest();
        dto.setName("Tự thêm");
        dto.setPrice(10_000L);

        assertThrows(UnauthorizedException.class, () -> service.addRepairItem(customer, 1001L, dto));

        verify(rescueRequestItemRepository, never()).save(any());
        assertEquals(630_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Khách đẩy vị trí xe cứu hộ → bị chặn")
    void customerCannotPushRescuerLocation() {
        assertThrows(UnauthorizedException.class,
                () -> service.updateRescuerLocation(customer, 1001L, 16.06, 108.2));

        assertNull(request.getRescuerLat());
        verify(locationTrackRepository, never()).save(any());
    }

    // ───────────── DFID001: chỉ nhân viên ĐƯỢC GÁN mới thao tác ─────────────

    @Test
    @DisplayName("Nhân viên cùng gara nhưng không được gán thu tiền mặt → bị chặn")
    void sameGarageUnassignedStaffCannotConfirmCash() {
        request.setStatus(RescueStatus.COMPLETED);

        assertThrows(UnauthorizedException.class, () -> service.confirmCashPaid(sameGarageStaffUser, 1001L));

        assertEquals(RescueStatus.COMPLETED, request.getStatus());
        assertNothingWritten();
    }

    @Test
    @DisplayName("Nhân viên không được gán đổi trạng thái đơn → bị chặn")
    void unassignedStaffCannotAdvance() {
        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(sameGarageStaffUser, 1001L, RescueStatus.TOW_TO_GARAGE));

        assertEquals(RescueStatus.TOWING, request.getStatus());
        assertNothingWritten();
    }

    @Test
    @DisplayName("Chủ gara khác đổi trạng thái đơn → bị chặn")
    void otherGarageOwnerCannotAdvance() {
        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(otherGarageOwner, 1001L, RescueStatus.TOW_TO_GARAGE));

        assertEquals(RescueStatus.TOWING, request.getStatus());
        assertNothingWritten();
    }

    // ───────────── DFID004: trạng thái trùng vẫn phải kiểm quyền ─────────────

    @Test
    @DisplayName("Chủ gara khác gửi đúng trạng thái hiện tại → bị chặn, không nhận được thông tin đơn")
    void sameStatusStillChecksAccess() {
        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(otherGarageOwner, 1001L, RescueStatus.TOWING));
        assertThrows(UnauthorizedException.class,
                () -> service.advanceStatus(customer, 1001L, RescueStatus.TOWING));
    }

    // ───────────── Người hợp lệ vẫn làm được ─────────────

    @Test
    @DisplayName("Nhân viên được gán bấm về xưởng → TOW_TO_GARAGE")
    void assignedStaffCanMarkTowToGarage() {
        when(rescueRequestRepository.existsFieldBusyOrderForStaff(any(), eq(1001L))).thenReturn(false);

        RescueRequestResponse res = service.advanceStatus(assignedStaffUser, 1001L, RescueStatus.TOW_TO_GARAGE);

        assertNotNull(res);
        assertEquals(RescueStatus.TOW_TO_GARAGE, request.getStatus());
        verify(statusHistoryRepository).save(argThat(h -> h.getActorType() == ActorType.GARAGE_STAFF));
    }

    @Test
    @DisplayName("Chủ gara của đơn bấm hoàn thành ở xưởng → COMPLETED, lịch sử ghi actor GARAGE_OWNER")
    void ownerCanCompleteAtGarage() {
        request.setStatus(RescueStatus.TOW_TO_GARAGE);
        request.setQuoteStatus("APPROVED");

        RescueRequestResponse res = service.advanceStatus(owner, 1001L, RescueStatus.COMPLETED);

        assertNotNull(res);
        assertEquals(RescueStatus.COMPLETED, request.getStatus());
        assertNotNull(request.getCompletedAt());
        verify(statusHistoryRepository).save(argThat(h -> h.getActorType() == ActorType.GARAGE_OWNER));
    }
}
