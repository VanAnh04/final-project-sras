package com.sras.backend.service.impl;

import com.sras.backend.dto.request.SendMessageRequest;
import com.sras.backend.dto.response.ChatMessageResponse;
import com.sras.backend.dto.response.ConversationResponse;
import com.sras.backend.entity.ChatMessage;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageStaff;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.RescueStatus;
import com.sras.backend.entity.enums.UserRole;
import com.sras.backend.exception.BadRequestException;
import com.sras.backend.exception.ResourceNotFoundException;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.ChatMessageRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.UserRepository;
import com.sras.backend.service.push.PushService;
import com.sras.backend.websocket.ChatWebSocketHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Phân quyền chat (kiểu Messenger, xét theo quan hệ): ai được nhắn / xem hội thoại với ai — không cần DB.
 *
 * <p>Thế giới giả lập: gara G (chủ O) có nhân viên S (được gán đơn R) và đồng nghiệp S2 (không được gán);
 * khách C đặt đơn R ở gara G. Người ngoài: khách X (chưa từng đặt ở G), chủ gara O2 của gara khác.
 */
class ChatPermissionFlowTest {

    private static final long REQUEST_ID = 100L;

    private ChatMessageRepository chatMessageRepository;
    private ChatWebSocketHandler ws;
    private ChatServiceImpl service;
    private ChatPermissions permissions;
    private PushService pushService;

    private User customer, owner, staffUser, coworkerUser, outsider, otherOwner;
    private GarageStaff staff;
    private RescueRequest request;
    private Map<String, User> byRole;

    @BeforeEach
    void setUp() {
        chatMessageRepository = mock(ChatMessageRepository.class);
        RescueRequestRepository rescueRequestRepository = mock(RescueRequestRepository.class);
        GarageRepository garageRepository = mock(GarageRepository.class);
        GarageStaffRepository garageStaffRepository = mock(GarageStaffRepository.class);
        UserRepository userRepository = mock(UserRepository.class);
        ws = mock(ChatWebSocketHandler.class);
        pushService = mock(PushService.class);

        customer = user(1L, "Khách C", UserRole.CUSTOMER);
        owner = user(2L, "Chủ gara O", UserRole.GARAGE_OWNER);
        staffUser = user(3L, "Nhân viên S", UserRole.GARAGE_STAFF);
        coworkerUser = user(4L, "Đồng nghiệp S2", UserRole.GARAGE_STAFF);
        outsider = user(5L, "Khách ngoài X", UserRole.CUSTOMER);
        otherOwner = user(6L, "Chủ gara khác O2", UserRole.GARAGE_OWNER);
        for (User u : List.of(customer, owner, staffUser, coworkerUser, outsider, otherOwner)) {
            when(userRepository.findById(u.getId())).thenReturn(Optional.of(u));
        }

        Garage garage = garage(10L, owner);
        Garage otherGarage = garage(11L, otherOwner);
        staff = staff(20L, garage, staffUser);
        GarageStaff coworker = staff(21L, garage, coworkerUser);

        when(garageRepository.findByOwner(owner)).thenReturn(Optional.of(garage));
        when(garageRepository.findByOwner(otherOwner)).thenReturn(Optional.of(otherGarage));
        when(garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(staffUser)).thenReturn(List.of(staff));
        when(garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(coworkerUser)).thenReturn(List.of(coworker));
        when(garageStaffRepository.findByGarageAndUserAndIsDeletedFalse(garage, staffUser)).thenReturn(Optional.of(staff));
        when(garageStaffRepository.findByGarageAndUserAndIsDeletedFalse(garage, coworkerUser)).thenReturn(Optional.of(coworker));
        when(garageStaffRepository.findByGarageAndIsDeletedFalseOrderByCreatedAtDesc(garage)).thenReturn(List.of(coworker, staff));
        when(rescueRequestRepository.existsByCustomerAndGarageAndIsDeletedFalse(customer, garage)).thenReturn(true);
        when(rescueRequestRepository.existsByCustomerAndStaffInAndIsDeletedFalse(eq(customer), any()))
                .thenAnswer(inv -> ((Collection<?>) inv.getArgument(1)).contains(staff));

        request = new RescueRequest();
        request.setId(REQUEST_ID);
        request.setCode("RQ1");
        request.setCustomer(customer);
        request.setGarage(garage);
        request.setStaff(staff);
        request.setStatus(RescueStatus.EN_ROUTE);
        when(rescueRequestRepository.findByIdAndIsDeletedFalse(REQUEST_ID)).thenReturn(Optional.of(request));

        when(chatMessageRepository.save(any(ChatMessage.class))).thenAnswer(inv -> {
            ChatMessage m = inv.getArgument(0);
            m.setId(999L);
            return m;
        });
        when(chatMessageRepository.findThreadBetweenUsers(anyLong(), anyLong())).thenReturn(List.of());

        RescueParticipants participants = new RescueParticipants(garageStaffRepository);
        permissions = new ChatPermissions(garageRepository, garageStaffRepository, rescueRequestRepository);
        service = new ChatServiceImpl(chatMessageRepository, rescueRequestRepository, garageRepository,
                garageStaffRepository, participants, permissions, userRepository, ws, pushService);

        byRole = Map.of("CUSTOMER", customer, "GARAGE", owner, "STAFF", staffUser);
    }

    // ─────────────────────────── Người trong đơn ───────────────────────────

    @ParameterizedTest(name = "{0} nhắn {1}: tới đúng người, đẩy WS cho người nhận")
    @CsvSource({
            "CUSTOMER, GARAGE", "CUSTOMER, STAFF",
            "GARAGE, CUSTOMER", "GARAGE, STAFF",
            "STAFF, CUSTOMER", "STAFF, GARAGE"})
    void participantsChatEachOther(String fromRole, String toRole) {
        User from = byRole.get(fromRole);
        User to = byRole.get(toRole);

        ChatMessageResponse res = service.sendMessage(from, REQUEST_ID, msg(toRole, null));

        assertEquals(from.getId(), res.getSenderId());
        assertEquals(to.getId(), res.getRecipientId());
        verify(ws).sendToUser(eq(to.getId()), anyString());
    }

    @Test
    void ownerChatsUnassignedStaffByUserId() {
        ChatMessageResponse res = service.sendMessage(owner, REQUEST_ID, msg("STAFF", coworkerUser.getId()));
        assertEquals(coworkerUser.getId(), res.getRecipientId());
        assertEquals("STAFF", res.getRecipientRole());
    }

    @Test
    void staffCannotChatCoworker() {
        UnauthorizedException e = assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(staffUser, REQUEST_ID, msg("STAFF", coworkerUser.getId())));
        assertEquals("Bạn không thể nhắn tin với người này", e.getMessage());
        assertThrows(UnauthorizedException.class,
                () -> service.getThread(coworkerUser, REQUEST_ID, "STAFF", staffUser.getId()));
        verify(chatMessageRepository, never()).save(any());
    }

    @Test
    void peerUserIdWinsOverRoleSoMessageGoesToTheChosenPerson() {
        // Trước đây: chủ gara chọn S2 nhưng tin rơi vào nhân viên được gán S của đơn mỏ neo.
        ChatMessageResponse res = service.sendMessage(owner, REQUEST_ID, msg("STAFF", coworkerUser.getId()));
        assertEquals(coworkerUser.getId(), res.getRecipientId());
        verify(ws, never()).sendToUser(eq(staffUser.getId()), anyString());
    }

    // ─────────────────────────── Người ngoài bị chặn ───────────────────────────

    @ParameterizedTest(name = "Người ngoài #{0} nhắn {1} → 401")
    @CsvSource({"5, GARAGE", "5, STAFF", "6, CUSTOMER"})
    void outsidersCannotSend(long senderId, String peer) {
        User sender = senderId == 5L ? outsider : otherOwner;
        UnauthorizedException e = assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(sender, REQUEST_ID, msg(peer, null)));
        assertEquals("Bạn không thuộc đơn cứu hộ này", e.getMessage());
        verify(chatMessageRepository, never()).save(any());
    }

    @Test
    void unassignedStaffCannotMessageTheCustomer() {
        UnauthorizedException e = assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(coworkerUser, REQUEST_ID, msg("CUSTOMER", null)));
        assertEquals("Bạn không thể nhắn tin với người này", e.getMessage());
        verify(chatMessageRepository, never()).save(any());
    }

    @Test
    void outsiderCannotUsePeerUserIdToReachAParticipant() {
        assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(outsider, REQUEST_ID, msg("GARAGE", owner.getId())));
    }

    @Test
    void participantCannotMessageSomeoneOutsideTheRequest() {
        assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(customer, REQUEST_ID, msg("GARAGE", otherOwner.getId())));
        assertThrows(UnauthorizedException.class,
                () -> service.sendMessage(customer, REQUEST_ID, msg("CUSTOMER", outsider.getId())));
        verify(chatMessageRepository, never()).save(any());
    }

    @Test
    void unknownPeerUserIdIsNotFound() {
        assertThrows(ResourceNotFoundException.class,
                () -> service.sendMessage(customer, REQUEST_ID, msg("GARAGE", 12345L)));
    }

    @Test
    void customerCannotReachStaffBeforeAssignment() {
        request.setStaff(null);
        BadRequestException e = assertThrows(BadRequestException.class,
                () -> service.sendMessage(customer, REQUEST_ID, msg("STAFF", null)));
        assertEquals("Đơn chưa được gán nhân viên", e.getMessage());
    }

    // ─────────────────────────── Xem lịch sử ───────────────────────────

    @Test
    void participantsCanReadTheirThread() {
        service.getThread(customer, REQUEST_ID, "GARAGE", null);
        verify(chatMessageRepository).findThreadBetweenUsers(customer.getId(), owner.getId());
        service.getThread(owner, REQUEST_ID, "STAFF", coworkerUser.getId());
        verify(chatMessageRepository).findThreadBetweenUsers(owner.getId(), coworkerUser.getId());
    }

    @Test
    void outsidersCannotReadThreads() {
        assertThrows(UnauthorizedException.class, () -> service.getThread(outsider, REQUEST_ID, "GARAGE", null));
        assertThrows(UnauthorizedException.class, () -> service.getThread(otherOwner, REQUEST_ID, "CUSTOMER", null));
        assertThrows(UnauthorizedException.class, () -> service.getThread(coworkerUser, REQUEST_ID, "CUSTOMER", null));
        verify(chatMessageRepository, never()).findThreadBetweenUsers(anyLong(), anyLong());
    }

    // ─────────────────────────── Hộp thư & push ───────────────────────────

    @Test
    void inboxHidesConversationsThatAreNoLongerAllowed() {
        // Tin cũ giữa hai nhân viên (trước khi cấm) + tin với chủ gara.
        when(chatMessageRepository.findAllInvolvingUser(staffUser.getId())).thenReturn(List.of(
                message(1L, coworkerUser, staffUser), message(2L, owner, staffUser)));

        List<ConversationResponse> inbox = service.listConversations(staffUser);

        assertEquals(1, inbox.size());
        assertEquals(owner.getId(), inbox.get(0).getPeerId());
    }

    @Test
    void chatPushCarriesSenderIdSoTheAppOpensTheRightPerson() {
        when(ws.isOnline(owner.getId())).thenReturn(false);

        service.sendMessage(staffUser, REQUEST_ID, msg("GARAGE", null));

        verify(pushService).sendAfterCommit(eq(owner.getId()), any(), anyString(), anyString(),
                argThat(data -> Long.valueOf(staffUser.getId()).equals(data.get("peerUserId"))
                        && "STAFF".equals(data.get("peer"))));
    }

    // ─────────────────────────── Bảng quan hệ ───────────────────────────

    @Test
    void relationshipTableIsSymmetric() {
        List<User> all = List.of(customer, owner, staffUser, coworkerUser, outsider, otherOwner);
        for (User a : all) {
            for (User b : all) {
                assertEquals(permissions.canChat(a, b), permissions.canChat(b, a), a.getFullName() + " ↔ " + b.getFullName());
            }
        }
    }

    @Test
    void relationshipTable() {
        assertTrue(permissions.canChat(customer, owner), "khách ↔ gara có đơn");
        assertTrue(permissions.canChat(customer, staffUser), "khách ↔ nhân viên được gán");
        assertTrue(permissions.canChat(owner, coworkerUser), "chủ gara ↔ nhân viên của mình");
        assertFalse(permissions.canChat(staffUser, coworkerUser), "nhân viên ↔ nhân viên");
        assertFalse(permissions.canChat(customer, coworkerUser), "khách ↔ nhân viên không được gán");
        assertFalse(permissions.canChat(customer, otherOwner), "khách ↔ gara chưa từng đặt");
        assertFalse(permissions.canChat(outsider, owner), "khách lạ ↔ gara");
        assertFalse(permissions.canChat(otherOwner, staffUser), "gara khác ↔ nhân viên");
        assertFalse(permissions.canChat(customer, customer), "tự nhắn");
    }

    // ─────────────────────────── helpers ───────────────────────────

    private static SendMessageRequest msg(String peer, Long peerUserId) {
        SendMessageRequest r = new SendMessageRequest();
        r.setPeer(peer);
        r.setPeerUserId(peerUserId);
        r.setContent("xin chào");
        return r;
    }

    private ChatMessage message(long id, User sender, User recipient) {
        ChatMessage m = new ChatMessage();
        m.setId(id);
        m.setRescueRequest(request);
        m.setSender(sender);
        m.setRecipient(recipient);
        m.setContent("tin " + id);
        return m;
    }

    private static User user(long id, String name, UserRole role) {
        User u = new User();
        u.setId(id);
        u.setFullName(name);
        u.setRole(role);
        return u;
    }

    private static Garage garage(long id, User owner) {
        Garage g = new Garage();
        g.setId(id);
        g.setOwner(owner);
        return g;
    }

    private static GarageStaff staff(long id, Garage garage, User user) {
        GarageStaff s = new GarageStaff();
        s.setId(id);
        s.setGarage(garage);
        s.setUser(user);
        return s;
    }
}
