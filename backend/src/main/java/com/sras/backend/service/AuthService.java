package com.sras.backend.service;

import com.sras.backend.dto.request.LoginRequest;
import com.sras.backend.dto.request.RegisterRequest;
import com.sras.backend.dto.request.ResendOtpRequest;
import com.sras.backend.dto.request.VerifyOtpRequest;
import com.sras.backend.dto.response.AuthResponse;

public interface AuthService {
    void register(RegisterRequest request);
    AuthResponse verifyOtp(VerifyOtpRequest request);
    AuthResponse login(LoginRequest request);
    AuthResponse refreshToken(String refreshToken);
    void logout(String refreshToken);
    void resendOtp(ResendOtpRequest request);

    // Clerk — login Google cho customer (token-exchange: đổi Clerk token lấy JWT hệ thống)
    com.sras.backend.dto.response.ClerkExchangeResponse clerkExchange(
            com.sras.backend.dto.request.ClerkExchangeRequest request);
    void clerkSendPhoneOtp(com.sras.backend.dto.request.ClerkSendOtpRequest request);
    AuthResponse clerkRegisterWithOtp(com.sras.backend.dto.request.ClerkRegisterRequest request);

    // Clerk — login Apple cho customer (cùng token-exchange; user mới dùng chung /clerk/send-otp + /clerk/register)
    com.sras.backend.dto.response.ClerkExchangeResponse appleExchange(
            com.sras.backend.dto.request.ClerkExchangeRequest request);

    // Google — login Google cho Web Admin / Garage Owner
    com.sras.backend.dto.response.ClerkExchangeResponse googleCheck(
            com.sras.backend.dto.request.GoogleCheckRequest request);

    void sendEmailOtp(com.sras.backend.dto.request.SendEmailOtpRequest request);
    void verifyEmailOtp(com.sras.backend.dto.request.VerifyEmailOtpRequest request);

    /** Gửi OTP SMS xác thực số điện thoại cho tài khoản đang đăng nhập (Google/Apple/Email). */
    void sendPhoneLinkOtp(String principal, com.sras.backend.dto.request.SendPhoneOtpRequest request);

    /** Xác thực OTP SMS và gắn số điện thoại chính chủ vào tài khoản đang đăng nhập. */
    AuthResponse.UserDetails verifyPhoneLinkOtp(String principal, com.sras.backend.dto.request.VerifyPhoneOtpRequest request);

    /** Sửa hồ sơ của chính người đang đăng nhập ({@code principal} = SĐT trong JWT). */
    AuthResponse.UserDetails updateProfile(String principal, com.sras.backend.dto.request.UpdateProfileRequest request);

    void forgotPasswordSendOtp(com.sras.backend.dto.request.ForgotPasswordSendOtpRequest request);
    void forgotPasswordVerifyOtp(com.sras.backend.dto.request.ForgotPasswordVerifyOtpRequest request);
    void forgotPasswordReset(com.sras.backend.dto.request.ForgotPasswordResetRequest request);
    void changePassword(String identifier, com.sras.backend.dto.request.ChangePasswordRequest request);

    AuthResponse.UserDetails getCurrentUserProfile(String phone);
    AuthResponse syncRole(String phone);

    /** Xóa vĩnh viễn tài khoản người dùng theo yêu cầu Apple/Google Store. */
    void deleteAccount(String identifier);
}