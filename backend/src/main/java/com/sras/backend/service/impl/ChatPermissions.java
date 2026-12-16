package com.sras.backend.service.impl;

import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageStaff;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.User;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RescueRequestRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Objects;
import java.util.Optional;

/**
 * Luật ai được nhắn tin cho ai (chat kiểu Messenger — hội thoại theo cặp người, không theo đơn).
 * Hai người chat được khi có quan hệ thật, xét theo cả hai chiều:
 * <ul>
 *   <li>khách ↔ chủ gara: khách có đơn ở gara đó;</li>
 *   <li>khách ↔ nhân viên: nhân viên được gán cho một đơn của khách;</li>
 *   <li>chủ gara ↔ nhân viên: nhân viên thuộc gara đó.</li>
 * </ul>
 * Nhân viên không nhắn tin với nhau (kể cả cùng gara).
 * Ngoài ra tin nhắn được gắn vào một đơn ("mỏ neo"), nên cả hai bên phải liên quan tới đơn đó
 * ({@link #isLinkedToRequest}).
 */
@Component
@RequiredArgsConstructor
public class ChatPermissions {

    private final GarageRepository garageRepository;
    private final GarageStaffRepository garageStaffRepository;
    private final RescueRequestRepository rescueRequestRepository;

    /** true nếu {@code a} và {@code b} có quan hệ cho phép nhắn tin với nhau. */
    public boolean canChat(User a, User b) {
        if (a == null || b == null || Objects.equals(a.getId(), b.getId())) return false;
        Optional<Garage> garageOfA = garageRepository.findByOwner(a);
        Optional<Garage> garageOfB = garageRepository.findByOwner(b);
        List<GarageStaff> staffOfA = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(a);
        List<GarageStaff> staffOfB = garageStaffRepository.findByUserAndIsDeletedFalseOrderByIdDesc(b);

        // Chủ gara ↔ nhân viên của gara mình
        if (garageOfA.isPresent() && staffOfB.stream().anyMatch(s -> sameGarage(s.getGarage(), garageOfA.get()))) return true;
        if (garageOfB.isPresent() && staffOfA.stream().anyMatch(s -> sameGarage(s.getGarage(), garageOfB.get()))) return true;
        // Khách ↔ chủ gara: khách có đơn ở gara đó
        if (garageOfB.isPresent() && rescueRequestRepository.existsByCustomerAndGarageAndIsDeletedFalse(a, garageOfB.get())) return true;
        if (garageOfA.isPresent() && rescueRequestRepository.existsByCustomerAndGarageAndIsDeletedFalse(b, garageOfA.get())) return true;
        // Khách ↔ nhân viên được gán cho đơn của khách
        if (!staffOfB.isEmpty() && rescueRequestRepository.existsByCustomerAndStaffInAndIsDeletedFalse(a, staffOfB)) return true;
        return !staffOfA.isEmpty() && rescueRequestRepository.existsByCustomerAndStaffInAndIsDeletedFalse(b, staffOfA);
    }

    /** true nếu {@code user} là khách của đơn, chủ gara của đơn, hoặc nhân viên của gara đang giữ đơn. */
    public boolean isLinkedToRequest(RescueRequest req, User user) {
        if (req == null || user == null) return false;
        if (req.getCustomer() != null && Objects.equals(req.getCustomer().getId(), user.getId())) return true;
        if (req.getStaff() != null && req.getStaff().getUser() != null
                && Objects.equals(req.getStaff().getUser().getId(), user.getId())) return true;
        Garage garage = req.getGarage();
        if (garage == null) return false;
        if (garage.getOwner() != null && Objects.equals(garage.getOwner().getId(), user.getId())) return true;
        return garageStaffRepository.findByGarageAndUserAndIsDeletedFalse(garage, user).isPresent();
    }

    private static boolean sameGarage(Garage x, Garage y) {
        return x != null && y != null && Objects.equals(x.getId(), y.getId());
    }
}
