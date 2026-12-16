package com.sras.backend.service.impl;

import com.sras.backend.dto.request.AddRepairItemRequest;
import com.sras.backend.dto.request.UpdateEstimatedCompletionRequest;
import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.entity.*;
import com.sras.backend.entity.enums.*;
import com.sras.backend.exception.BadRequestException;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.*;
import com.sras.backend.service.NotificationService;
import com.sras.backend.service.RescuePricingConfigService;
import com.sras.backend.service.RoutingService;
import com.sras.backend.service.InventoryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TowingFlowUpgradeTest {

    @Mock
    private RescueRequestRepository rescueRequestRepository;
    @Mock
    private DispatchOfferRepository dispatchOfferRepository;
    @Mock
    private RescueStatusHistoryRepository statusHistoryRepository;
    @Mock
    private RescueRequestPhotoRepository photoRepository;
    @Mock
    private GarageRepository garageRepository;
    @Mock
    private GarageStaffRepository garageStaffRepository;
    @Mock
    private RescueVehicleRepository rescueVehicleRepository;
    @Mock
    private CustomerVehicleRepository customerVehicleRepository;
    @Mock
    private RatingRepository ratingRepository;
    @Mock
    private RescueRequestItemRepository rescueRequestItemRepository;
    @Mock
    private ServiceRepository serviceRepository;
    @Mock
    private RescuePricingConfigService pricingConfigService;
    @Mock
    private RoutingService routingService;
    @Mock
    private NotificationService notificationService;
    @Mock
    private WalletTransactionRepository walletTransactionRepository;
    @Mock
    private SystemWalletRepository systemWalletRepository;
    @Mock
    private UserRepository userRepository;
    @Mock
    private ComplaintRepository complaintRepository;
    @Mock
    private RescuePricingConfigRepository rescuePricingConfigRepository;
    @Mock
    private LocationTrackRepository locationTrackRepository;
    @Mock
    private PaymentRepository paymentRepository;
    @Mock
    private RescueNotifier rescueNotifier;
    @Mock
    private InventoryService inventoryService;

    @InjectMocks
    private RescueRequestServiceImpl service;

    private User customer;
    private User staffUser;
    private Garage garage;
    private GarageStaff staff;
    private RescueRequest request;

    @BeforeEach
    void setUp() {
        customer = new User();
        customer.setId(10L);
        customer.setFullName("Nguyễn Văn A");
        customer.setRole(UserRole.CUSTOMER);

        staffUser = new User();
        staffUser.setId(20L);
        staffUser.setFullName("Thợ Cứu Hộ B");
        staffUser.setRole(UserRole.GARAGE_STAFF);

        garage = new Garage();
        garage.setId(100L);
        garage.setName("Garage Quận 7 Uy Tín");
        garage.setOwner(staffUser);
        garage.setLat(10.7300000);
        garage.setLng(106.7000000);

        staff = new GarageStaff();
        staff.setId(200L);
        staff.setUser(staffUser);
        staff.setGarage(garage);

        request = new RescueRequest();
        request.setId(1001L);
        request.setCustomer(customer);
        request.setGarage(garage);
        request.setStaff(staff);
        request.setStatus(RescueStatus.TOW_TO_GARAGE);
        request.setRescueFee(150_000L);
        request.setTowingFee(300_000L);
        request.setServiceFee(0L);
        request.setTotalAmount(450_000L);
        request.setCommissionRate(new BigDecimal("0.10"));

        lenient().when(photoRepository.findByRequestIdIn(anyList())).thenReturn(new ArrayList<>());
        lenient().when(rescueRequestRepository.findByIdAndIsDeletedFalse(1001L)).thenReturn(Optional.of(request));
    }

    @Test
    @DisplayName("Feature A: Gara staff cập nhật giờ dự kiến bàn giao xe (estimatedCompletionAt) thành công")
    void testUpdateEstimatedCompletion_Success() {
        OffsetDateTime eta = OffsetDateTime.now().plusHours(3);
        UpdateEstimatedCompletionRequest reqDto = new UpdateEstimatedCompletionRequest();
        reqDto.setEstimatedCompletionAt(eta);

        RescueRequestResponse res = service.updateEstimatedCompletion(staffUser, 1001L, reqDto);

        assertNotNull(res);
        assertEquals(eta, request.getEstimatedCompletionAt());
        verify(rescueRequestRepository).save(request);
        verify(statusHistoryRepository).save(any(RescueStatusHistory.class));
        verify(notificationService).createNotification(
                eq(customer),
                eq(NotificationType.SYSTEM_WARNING),
                contains("Hẹn giờ hoàn thành"),
                contains("dự kiến hoàn thành xe của bạn"),
                eq("RESCUE_REQUEST"),
                eq(1001L)
        );
    }

    @Test
    @DisplayName("Feature C1: Thêm phụ tùng nhỏ (< 500k) tại xưởng -> Trạng thái APPROVED và cộng thẳng vào serviceFee")
    void testAddRepairItem_BelowThreshold_AutoApproved() {
        AddRepairItemRequest reqDto = new AddRepairItemRequest();
        reqDto.setName("Bugi NGK");
        reqDto.setPrice(150_000L);
        reqDto.setQuantity((short) 1);

        service.addRepairItem(staffUser, 1001L, reqDto);

        ArgumentCaptor<RescueRequestItem> itemCaptor = ArgumentCaptor.forClass(RescueRequestItem.class);
        verify(rescueRequestItemRepository).save(itemCaptor.capture());
        RescueRequestItem savedItem = itemCaptor.getValue();

        assertEquals(ItemStatus.APPROVED, savedItem.getStatus());
        assertEquals(150_000L, savedItem.getAmount());
        assertEquals(ItemPhase.AT_GARAGE, savedItem.getPhase());
        // serviceFee = 0 + 150k = 150k; total = 150k (rescue) + 300k (towing) + 150k (service) = 600k
        assertEquals(150_000L, request.getServiceFee());
        assertEquals(600_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C2: Thêm phụ tùng đắt tiền (>= 500k) tại xưởng -> Trạng thái PENDING, CHƯA cộng tiền")
    void testAddRepairItem_AtGarage_AboveThreshold_Pending() {
        AddRepairItemRequest reqDto = new AddRepairItemRequest();
        reqDto.setName("Bình ắc quy GS 12V 45Ah");
        reqDto.setPrice(850_000L);
        reqDto.setQuantity((short) 1);

        service.addRepairItem(staffUser, 1001L, reqDto);

        ArgumentCaptor<RescueRequestItem> itemCaptor = ArgumentCaptor.forClass(RescueRequestItem.class);
        verify(rescueRequestItemRepository).save(itemCaptor.capture());
        RescueRequestItem savedItem = itemCaptor.getValue();

        assertEquals(ItemStatus.PENDING, savedItem.getStatus());
        assertEquals(850_000L, savedItem.getAmount());
        assertEquals(ItemPhase.AT_GARAGE, savedItem.getPhase());
        // Chưa được duyệt -> serviceFee vẫn là 0, total vẫn là 450k
        assertEquals(0L, request.getServiceFee());
        assertEquals(450_000L, request.getTotalAmount());

        // Bắn thông báo yêu cầu khách xác nhận
        verify(notificationService).createNotification(
                eq(customer),
                eq(NotificationType.SYSTEM_WARNING),
                contains("Xác nhận phát sinh"),
                contains("Vui lòng vào app xác nhận"),
                eq("RESCUE_REQUEST"),
                eq(1001L)
        );
    }

    @Test
    @DisplayName("Feature C3: Khách hàng đồng ý duyệt thay thế phụ tùng (approveRepairItem) -> Chuyển APPROVED, cộng tiền")
    void testApproveRepairItem_CustomerApproves() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(501L);
        item.setRequest(request);
        item.setNameSnapshot("Bình ắc quy GS 12V 45Ah");
        item.setUnitPriceSnapshot(850_000L);
        item.setQuantity((short) 1);
        item.setAmount(850_000L);
        item.setStatus(ItemStatus.PENDING);
        when(rescueRequestItemRepository.findById(501L)).thenReturn(Optional.of(item));

        RescueRequestResponse res = service.approveRepairItem(customer, 1001L, 501L);

        assertNotNull(res);
        assertEquals(ItemStatus.APPROVED, item.getStatus());
        assertNotNull(item.getRespondedAt());
        // Đã cộng 850k vào serviceFee -> 850k; total = 450k + 850k = 1.300.000đ
        assertEquals(850_000L, request.getServiceFee());
        assertEquals(1_300_000L, request.getTotalAmount());

        // Bắn thông báo báo cho thợ biết khách đã duyệt
        verify(notificationService).createNotification(
                eq(staffUser),
                eq(NotificationType.QUOTE_RESPONDED),
                eq("Khách đã duyệt phụ tùng"),
                contains("Bạn có thể tiến hành lắp đặt"),
                eq("RESCUE_REQUEST"),
                eq(1001L)
        );
    }

    @Test
    @DisplayName("Feature C4: Khách hàng từ chối thay thế phụ tùng (rejectRepairItem) -> Chuyển REJECTED, KHÔNG cộng tiền")
    void testRejectRepairItem_CustomerRejects() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(501L);
        item.setRequest(request);
        item.setNameSnapshot("Bình ắc quy GS 12V 45Ah");
        item.setUnitPriceSnapshot(850_000L);
        item.setQuantity((short) 1);
        item.setAmount(850_000L);
        item.setStatus(ItemStatus.PENDING);
        when(rescueRequestItemRepository.findById(501L)).thenReturn(Optional.of(item));

        RescueRequestResponse res = service.rejectRepairItem(customer, 1001L, 501L);

        assertNotNull(res);
        assertEquals(ItemStatus.REJECTED, item.getStatus());
        assertNotNull(item.getRespondedAt());
        // Không cộng tiền
        assertEquals(0L, request.getServiceFee());
        assertEquals(450_000L, request.getTotalAmount());

        // Bắn thông báo cho thợ biết khách từ chối
        verify(notificationService).createNotification(
                eq(staffUser),
                eq(NotificationType.SYSTEM_WARNING),
                eq("Khách từ chối phụ tùng"),
                contains("Vui lòng giữ nguyên linh kiện cũ"),
                eq("RESCUE_REQUEST"),
                eq(1001L)
        );
    }

    @Test
    @DisplayName("Feature C5: Người dùng lạ không phải khách của đơn -> Bị chặn UnauthorizedException")
    void testApproveRepairItem_UnauthorizedUser() {
        User hacker = new User();
        hacker.setId(999L);
        hacker.setFullName("Người lạ");

        assertThrows(UnauthorizedException.class, () -> service.approveRepairItem(hacker, 1001L, 501L));
        assertThrows(UnauthorizedException.class, () -> service.rejectRepairItem(hacker, 1001L, 501L));
    }

    @Test
    @DisplayName("Feature C6: Cố tình duyệt lại item đã duyệt trước đó -> Bị chặn BadRequestException")
    void testApproveRepairItem_AlreadyApproved() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(501L);
        item.setRequest(request);
        item.setStatus(ItemStatus.APPROVED);
        when(rescueRequestItemRepository.findById(501L)).thenReturn(Optional.of(item));

        assertThrows(BadRequestException.class, () -> service.approveRepairItem(customer, 1001L, 501L));
    }

    @Test
    @DisplayName("Feature C7: Thợ xác nhận phụ tùng theo thỏa thuận trực tiếp (staffConfirmRepairItem) -> Chuyển APPROVED, cộng tiền, lưu vết STAFF_VERIFIED")
    void testStaffConfirmRepairItem_Success() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(502L);
        item.setRequest(request);
        item.setNameSnapshot("Củ đề Denso");
        item.setUnitPriceSnapshot(1_200_000L);
        item.setQuantity((short) 1);
        item.setAmount(1_200_000L);
        item.setStatus(ItemStatus.PENDING);
        when(rescueRequestItemRepository.findById(502L)).thenReturn(Optional.of(item));

        com.sras.backend.dto.request.StaffConfirmItemRequest reqDto =
                com.sras.backend.dto.request.StaffConfirmItemRequest.builder()
                        .note("Khách gọi điện đồng ý lúc 10h15")
                        .evidencePhotoUrl("https://storage.sras.com/proof_502.jpg")
                        .build();

        RescueRequestResponse res = service.staffConfirmRepairItem(staffUser, 1001L, 502L, reqDto);

        assertNotNull(res);
        assertEquals(ItemStatus.APPROVED, item.getStatus());
        assertEquals("STAFF_VERIFIED", item.getApprovedBy());
        assertEquals("Khách gọi điện đồng ý lúc 10h15", item.getApprovalNote());
        assertEquals("https://storage.sras.com/proof_502.jpg", item.getEvidencePhotoUrl());
        assertNotNull(item.getRespondedAt());

        // Kiểm tra cộng tiền chính xác
        assertEquals(1_200_000L, request.getServiceFee());
        assertEquals(450_000L + 1_200_000L, request.getTotalAmount());

        // Bắn thông báo cho khách hàng biết gara đã xác nhận theo thỏa thuận
        verify(notificationService).createNotification(
                eq(customer),
                eq(NotificationType.QUOTE_RESPONDED),
                eq("Gara đã xác nhận phụ tùng phát sinh"),
                contains("Củ đề Denso"),
                eq("RESCUE_REQUEST"),
                eq(1001L)
        );
    }

    @Test
    @DisplayName("Feature C8: Thợ hủy bỏ phụ tùng phát sinh (staffRejectRepairItem) -> Chuyển REJECTED, lưu vết STAFF_REJECTED, không cộng tiền")
    void testStaffRejectRepairItem_Success() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(503L);
        item.setRequest(request);
        item.setNameSnapshot("Lọc gió điều hòa");
        item.setUnitPriceSnapshot(350_000L);
        item.setQuantity((short) 1);
        item.setAmount(350_000L);
        item.setStatus(ItemStatus.PENDING);
        when(rescueRequestItemRepository.findById(503L)).thenReturn(Optional.of(item));

        com.sras.backend.dto.request.StaffConfirmItemRequest reqDto =
                com.sras.backend.dto.request.StaffConfirmItemRequest.builder()
                        .note("Khách bảo không cần thay")
                        .build();

        RescueRequestResponse res = service.staffRejectRepairItem(staffUser, 1001L, 503L, reqDto);

        assertNotNull(res);
        assertEquals(ItemStatus.REJECTED, item.getStatus());
        assertEquals("STAFF_REJECTED", item.getApprovedBy());
        assertEquals("Khách bảo không cần thay", item.getApprovalNote());
        assertEquals(0L, request.getServiceFee());
        assertEquals(450_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C9: Cố tình advance sang COMPLETED khi còn item PENDING -> Bị chặn BadRequestException")
    void testAdvanceStatus_CompletedWithPendingItem_ThrowsBadRequest() {
        RescueRequestItem item = new RescueRequestItem();
        item.setId(504L);
        item.setRequest(request);
        item.setStatus(ItemStatus.PENDING);
        when(rescueRequestItemRepository.findByRequestOrderByIdAsc(request))
                .thenReturn(java.util.List.of(item));

        BadRequestException ex = assertThrows(BadRequestException.class, () ->
                service.advanceStatus(staffUser, 1001L, RescueStatus.COMPLETED)
        );
        assertTrue(ex.getMessage().contains("chưa được xử lý"));
    }

    @Test
    @DisplayName("Feature C10: Tổng các phụ tùng tại xưởng >= 500k -> Toàn bộ gom thành gói PENDING chờ duyệt")
    void testAddRepairItem_AtGarage_SumExceeds500k_BatchPending() {
        RescueRequestItem item1 = new RescueRequestItem();
        item1.setId(601L);
        item1.setRequest(request);
        item1.setNameSnapshot("Lọc gió");
        item1.setUnitPriceSnapshot(250_000L);
        item1.setQuantity((short) 1);
        item1.setAmount(250_000L);
        item1.setPhase(ItemPhase.AT_GARAGE);
        item1.setStatus(ItemStatus.APPROVED);

        request.setServiceFee(250_000L);
        request.setTotalAmount(700_000L);

        when(rescueRequestItemRepository.findByRequestOrderByIdAsc(request))
                .thenReturn(java.util.List.of(item1));

        AddRepairItemRequest reqDto = new AddRepairItemRequest();
        reqDto.setName("Bugi Iridium");
        reqDto.setPrice(300_000L); // 250k + 300k = 550k >= 500k
        reqDto.setQuantity((short) 1);

        service.addRepairItem(staffUser, 1001L, reqDto);

        ArgumentCaptor<RescueRequestItem> itemCaptor = ArgumentCaptor.forClass(RescueRequestItem.class);
        verify(rescueRequestItemRepository).save(itemCaptor.capture());
        RescueRequestItem savedItem2 = itemCaptor.getValue();

        assertEquals(ItemStatus.PENDING, savedItem2.getStatus());
        assertEquals(300_000L, savedItem2.getAmount());

        // Item 1 trước đó tự động chuyển lại về PENDING và trừ tiền ra khỏi serviceFee
        assertEquals(ItemStatus.PENDING, item1.getStatus());
        assertEquals(0L, request.getServiceFee());
        assertEquals(450_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C11: Khách hàng duyệt toàn bộ phụ tùng phát sinh (approveAllRepairItems) -> Chuyển APPROVED, cộng tổng tiền")
    void testApproveAllRepairItems_CustomerSuccess() {
        RescueRequestItem item1 = new RescueRequestItem();
        item1.setId(601L);
        item1.setRequest(request);
        item1.setNameSnapshot("Mục 1");
        item1.setAmount(300_000L);
        item1.setStatus(ItemStatus.PENDING);

        RescueRequestItem item2 = new RescueRequestItem();
        item2.setId(602L);
        item2.setRequest(request);
        item2.setNameSnapshot("Mục 2");
        item2.setAmount(250_000L);
        item2.setStatus(ItemStatus.PENDING);

        when(rescueRequestItemRepository.findByRequestOrderByIdAsc(request))
                .thenReturn(java.util.List.of(item1, item2));

        RescueRequestResponse res = service.approveAllRepairItems(customer, 1001L);

        assertNotNull(res);
        assertEquals(ItemStatus.APPROVED, item1.getStatus());
        assertEquals("CUSTOMER", item1.getApprovedBy());
        assertEquals(ItemStatus.APPROVED, item2.getStatus());
        assertEquals("CUSTOMER", item2.getApprovedBy());

        // Tổng tiền 300k + 250k = 550k
        assertEquals(550_000L, request.getServiceFee());
        assertEquals(450_000L + 550_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C12: Thợ xác nhận toàn bộ theo thỏa thuận (staffConfirmAllRepairItems) -> Chuyển APPROVED, lưu vết STAFF_VERIFIED")
    void testStaffConfirmAllRepairItems_Success() {
        RescueRequestItem item1 = new RescueRequestItem();
        item1.setId(601L);
        item1.setRequest(request);
        item1.setNameSnapshot("Mục 1");
        item1.setAmount(400_000L);
        item1.setStatus(ItemStatus.PENDING);

        RescueRequestItem item2 = new RescueRequestItem();
        item2.setId(602L);
        item2.setRequest(request);
        item2.setNameSnapshot("Mục 2");
        item2.setAmount(200_000L);
        item2.setStatus(ItemStatus.PENDING);

        when(rescueRequestItemRepository.findByRequestOrderByIdAsc(request))
                .thenReturn(java.util.List.of(item1, item2));

        com.sras.backend.dto.request.StaffConfirmItemRequest reqDto =
                com.sras.backend.dto.request.StaffConfirmItemRequest.builder()
                        .note("Khách đồng ý trực tiếp tại gara")
                        .evidencePhotoUrl("https://storage.sras.com/batch_proof.jpg")
                        .build();

        RescueRequestResponse res = service.staffConfirmAllRepairItems(staffUser, 1001L, reqDto);

        assertNotNull(res);
        assertEquals(ItemStatus.APPROVED, item1.getStatus());
        assertEquals("STAFF_VERIFIED", item1.getApprovedBy());
        assertEquals("Khách đồng ý trực tiếp tại gara", item1.getApprovalNote());
        assertEquals("https://storage.sras.com/batch_proof.jpg", item1.getEvidencePhotoUrl());

        assertEquals(ItemStatus.APPROVED, item2.getStatus());
        assertEquals("STAFF_VERIFIED", item2.getApprovedBy());
        assertEquals("https://storage.sras.com/batch_proof.jpg", item2.getEvidencePhotoUrl());

        // Tổng 600k
        assertEquals(600_000L, request.getServiceFee());
        assertEquals(450_000L + 600_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C13: Thợ hủy toàn bộ phụ tùng phát sinh (staffRejectAllRepairItems) -> Chuyển REJECTED, không cộng tiền")
    void testStaffRejectAllRepairItems_Success() {
        RescueRequestItem item1 = new RescueRequestItem();
        item1.setId(601L);
        item1.setRequest(request);
        item1.setNameSnapshot("Mục 1");
        item1.setAmount(400_000L);
        item1.setStatus(ItemStatus.PENDING);

        when(rescueRequestItemRepository.findByRequestOrderByIdAsc(request))
                .thenReturn(java.util.List.of(item1));

        com.sras.backend.dto.request.StaffConfirmItemRequest reqDto =
                com.sras.backend.dto.request.StaffConfirmItemRequest.builder()
                        .note("Khách không đồng ý làm phát sinh")
                        .build();

        RescueRequestResponse res = service.staffRejectAllRepairItems(staffUser, 1001L, reqDto);

        assertNotNull(res);
        assertEquals(ItemStatus.REJECTED, item1.getStatus());
        assertEquals("STAFF_REJECTED", item1.getApprovedBy());
        assertEquals(0L, request.getServiceFee());
        assertEquals(450_000L, request.getTotalAmount());
    }

    @Test
    @DisplayName("Feature C14: Chuyển TOWING -> TOW_TO_GARAGE tự động giải phóng nhân viên & xe cứu hộ về FREE")
    void testAdvanceToTowToGarage_ReleasesStaffAndVehicle() {
        RescueVehicle vehicle = new RescueVehicle();
        vehicle.setId(300L);
        vehicle.setGarage(garage);
        vehicle.setLicensePlate("51C-999.99");
        vehicle.setStatus(WorkStatus.BUSY);

        staff.setStatus(WorkStatus.BUSY);
        request.setStatus(RescueStatus.TOWING);
        request.setQuoteType("ONSITE");
        request.setRescueVehicle(vehicle);

        when(rescueRequestRepository.existsFieldBusyOrderForStaff(staff, 1001L)).thenReturn(false);
        when(rescueRequestRepository.existsFieldBusyOrderForVehicle(vehicle, 1001L)).thenReturn(false);
        when(garageStaffRepository.save(any(GarageStaff.class))).thenAnswer(inv -> inv.getArgument(0));
        when(rescueVehicleRepository.save(any(RescueVehicle.class))).thenAnswer(inv -> inv.getArgument(0));

        RescueRequestResponse res = service.advanceStatus(staffUser, 1001L, RescueStatus.TOW_TO_GARAGE);

        assertNotNull(res);
        assertEquals(RescueStatus.TOW_TO_GARAGE, request.getStatus());
        assertEquals("TOW", request.getQuoteType());
        assertEquals(WorkStatus.FREE, staff.getStatus());
        assertEquals(WorkStatus.FREE, vehicle.getStatus());
        verify(garageStaffRepository).save(staff);
        verify(rescueVehicleRepository).save(vehicle);
    }

    @Test
    @DisplayName("Feature C15: Không giải phóng nhầm khi đơn kéo về xưởng cũ thanh toán PAID đúng lúc thợ đang chạy đơn mới")
    void testPayOldWorkshopOrder_DoesNotReleaseStaffBusyOnAnotherFieldJob() {
        RescueVehicle vehicle = new RescueVehicle();
        vehicle.setId(300L);
        vehicle.setGarage(garage);
        vehicle.setStatus(WorkStatus.BUSY);

        staff.setStatus(WorkStatus.BUSY);
        request.setStatus(RescueStatus.COMPLETED);
        request.setQuoteType("TOW");
        request.setPaymentMethod(RequestPaymentMethod.BANK_TRANSFER);
        request.setRescueVehicle(vehicle);

        // Nhân viên và xe cứu hộ đang bận ở đơn cứu hộ hiện trường khác (#2002)
        when(rescueRequestRepository.existsFieldBusyOrderForStaff(staff, 1001L)).thenReturn(true);
        when(rescueRequestRepository.existsFieldBusyOrderForVehicle(vehicle, 1001L)).thenReturn(true);

        RescueRequestResponse res = service.payByTransfer(customer, 1001L);

        assertNotNull(res);
        assertEquals(RescueStatus.PAID, request.getStatus());
        // Phải giữ nguyên BUSY vì đang chạy đơn khác!
        assertEquals(WorkStatus.BUSY, staff.getStatus());
        assertEquals(WorkStatus.BUSY, vehicle.getStatus());
        verify(garageStaffRepository, never()).save(staff);
        verify(rescueVehicleRepository, never()).save(vehicle);
    }

    @Test
    @DisplayName("Feature C16: Luật RescueStaffLockRules tách bạch chuẩn xác đơn hiện trường vs đơn kéo về xưởng")
    void testRescueStaffLockRules_FieldVsWorkshop() {
        // 1. Đơn kéo về xưởng (TOW) ở trạng thái TOWING -> vẫn khoá BUSY
        RescueRequest towing = new RescueRequest();
        towing.setStatus(RescueStatus.TOWING);
        towing.setQuoteType("TOW");
        assertTrue(com.sras.backend.util.RescueStaffLockRules.isBlockingFieldResource(towing));
        assertFalse(com.sras.backend.util.RescueStaffLockRules.isWorkshopManagedOrder(towing));

        // 2. Đơn kéo về xưởng đã tới gara (TOW_TO_GARAGE) -> không khoá BUSY, nằm ở tab Tại xưởng
        RescueRequest atWorkshop = new RescueRequest();
        atWorkshop.setStatus(RescueStatus.TOW_TO_GARAGE);
        atWorkshop.setQuoteType("TOW");
        assertFalse(com.sras.backend.util.RescueStaffLockRules.isBlockingFieldResource(atWorkshop));
        assertTrue(com.sras.backend.util.RescueStaffLockRules.isWorkshopManagedOrder(atWorkshop));

        // 3. Đơn kéo về xưởng sửa xong chờ thanh toán (COMPLETED) -> KHÔNG khoá ngược lại nhân viên
        RescueRequest workshopCompleted = new RescueRequest();
        workshopCompleted.setStatus(RescueStatus.COMPLETED);
        workshopCompleted.setQuoteType("TOW");
        workshopCompleted.setTowingFee(300_000L);
        assertFalse(com.sras.backend.util.RescueStaffLockRules.isBlockingFieldResource(workshopCompleted));
        assertTrue(com.sras.backend.util.RescueStaffLockRules.isWorkshopManagedOrder(workshopCompleted));

        // 4. Đơn sửa tại chỗ (ONSITE) vừa COMPLETED chờ thu tiền -> VẪN khoá BUSY tới khi PAID
        RescueRequest onsiteCompleted = new RescueRequest();
        onsiteCompleted.setStatus(RescueStatus.COMPLETED);
        onsiteCompleted.setQuoteType("ONSITE");
        onsiteCompleted.setTowingFee(0L);
        assertTrue(com.sras.backend.util.RescueStaffLockRules.isBlockingFieldResource(onsiteCompleted));
        assertFalse(com.sras.backend.util.RescueStaffLockRules.isWorkshopManagedOrder(onsiteCompleted));
    }

    @Test
    @DisplayName("Feature C17: getStaffActive bỏ qua đơn TOW_TO_GARAGE, ưu tiên trả về đơn cứu hộ hiện trường mới")
    void testGetStaffActive_IgnoresWorkshopOrders() {
        RescueRequest workshopOrder = new RescueRequest();
        workshopOrder.setId(1001L);
        workshopOrder.setStatus(RescueStatus.TOW_TO_GARAGE);
        workshopOrder.setQuoteType("TOW");
        workshopOrder.setCustomer(customer);
        workshopOrder.setGarage(garage);
        workshopOrder.setStaff(staff);

        RescueRequest newFieldOrder = new RescueRequest();
        newFieldOrder.setId(2002L);
        newFieldOrder.setStatus(RescueStatus.EN_ROUTE);
        newFieldOrder.setQuoteType("ONSITE");
        newFieldOrder.setCustomer(customer);
        newFieldOrder.setGarage(garage);
        newFieldOrder.setStaff(staff);

        when(garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(staffUser))
                .thenReturn(java.util.List.of(staff));
        when(rescueRequestRepository.findByStaffInAndIsDeletedFalseOrderByCreatedAtDesc(any()))
                .thenReturn(java.util.List.of(workshopOrder, newFieldOrder));

        RescueRequestResponse active = service.getStaffActive(staffUser);

        assertNotNull(active);
        assertEquals(2002L, active.getId());
    }

    @Test
    @DisplayName("Feature C18: Đã mở QR (BANK_TRANSFER + Payment PENDING) -> đổi ý chốt tiền mặt sẽ huỷ QR cũ và chốt CASH")
    void testConfirmCashPaid_CancelsPendingOrderQrPayments() {
        request.setStatus(RescueStatus.COMPLETED);
        request.setPaymentMethod(RequestPaymentMethod.BANK_TRANSFER);
        request.setTotalAmount(485_000L);
        garage.setCreditBalance(1_000_000L);

        Payment pendingQrOrder = new Payment();
        pendingQrOrder.setId(901L);
        pendingQrOrder.setRequest(request);
        pendingQrOrder.setPaymentType(PaymentType.RESCUE_ORDER);
        pendingQrOrder.setStatus(PaymentStatus.PENDING);

        Payment paidDeposit = new Payment();
        paidDeposit.setId(902L);
        paidDeposit.setRequest(request);
        paidDeposit.setPaymentType(PaymentType.RESCUE_DEPOSIT);
        paidDeposit.setStatus(PaymentStatus.SUCCESS);

        SystemWallet sysWallet = new SystemWallet();
        sysWallet.setBalance(0L);
        when(systemWalletRepository.findFirstByOrderByIdAsc()).thenReturn(Optional.of(sysWallet));
        when(paymentRepository.findByRequestOrderByCreatedAtDesc(request))
                .thenReturn(java.util.List.of(pendingQrOrder, paidDeposit));

        RescueRequestResponse res = service.confirmCashPaid(staffUser, 1001L);

        assertNotNull(res);
        assertEquals(RescueStatus.PAID, request.getStatus());
        assertEquals(RequestPaymentMethod.CASH, request.getPaymentMethod());
        assertEquals(Boolean.TRUE, request.getCashConfirmedByCustomer());
        // Mã QR cũ của đơn bị huỷ thành CANCELLED, còn tiền cọc SUCCESS giữ nguyên
        assertEquals(PaymentStatus.CANCELLED, pendingQrOrder.getStatus());
        assertEquals(PaymentStatus.SUCCESS, paidDeposit.getStatus());
        verify(paymentRepository).save(pendingQrOrder);
        verify(paymentRepository, never()).save(paidDeposit);
    }

    @Test
    @DisplayName("Feature C19: Không cho confirmCashPaid lần 2 nếu đơn đã PAID hoặc RATED")
    void testConfirmCashPaid_RejectsAlreadyPaidOrRated() {
        request.setStatus(RescueStatus.RATED);
        assertThrows(BadRequestException.class, () -> service.confirmCashPaid(staffUser, 1001L));
        verify(paymentRepository, never()).save(any());
    }
}
