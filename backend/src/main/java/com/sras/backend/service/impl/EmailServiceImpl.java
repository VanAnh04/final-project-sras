package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.service.EmailService;
import jakarta.mail.internet.MimeMessage;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;

@Service
@RequiredArgsConstructor
@Slf4j
public class EmailServiceImpl implements EmailService {

    private static final String BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";

    private final JavaMailSender mailSender;
    private final ObjectMapper objectMapper;

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    @Value("${mail.webhook.url:}")
    private String mailWebhookUrl;

    @Value("${mail.webhook.secret:}")
    private String mailWebhookSecret;

    @Value("${brevo.api-key:}")
    private String brevoApiKey;

    @Value("${brevo.sender-email:${spring.mail.username:duongthidiemvi2004@gmail.com}}")
    private String senderEmail;

    @Value("${brevo.sender-name:SRAS Rescue System}")
    private String senderName;

    @Override
    public void sendOtpEmail(String toEmail, String otp) {
        java.util.concurrent.CompletableFuture.runAsync(() -> {
            String subject = "Mã xác thực OTP - SRAS";
            String htmlContent = buildOtpHtmlContent(otp);
            try {
                if (StringUtils.hasText(mailWebhookUrl)) {
                    sendViaGoogleAppsScript(toEmail, subject, htmlContent);
                } else if (StringUtils.hasText(brevoApiKey)) {
                    sendViaBrevoApi(toEmail, subject, htmlContent);
                } else {
                    sendViaSmtp(toEmail, subject, htmlContent);
                }
            } catch (Exception e) {
                log.error("Failed to send OTP email to {}: {}", toEmail, e.getMessage());
            }
        });
    }

    /** Gửi qua Google Apps Script Web App (cổng 443 HTTPS, gửi thẳng từ Gmail cá nhân, không bị chặn SMTP 587) */
    private void sendViaGoogleAppsScript(String toEmail, String subject, String htmlContent) throws Exception {
        Map<String, Object> payload = Map.of(
                "secret", mailWebhookSecret != null ? mailWebhookSecret.trim() : "",
                "to", toEmail,
                "subject", subject,
                "name", senderName,
                "htmlBody", htmlContent
        );

        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(mailWebhookUrl.trim()))
                .timeout(Duration.ofSeconds(20))
                .header("Content-Type", "application/json; charset=UTF-8")
                .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(payload), StandardCharsets.UTF_8))
                .build();

        HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        String body = response.body() != null ? response.body() : "";
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new IllegalStateException("Apps Script returned HTTP " + response.statusCode() + ": " + body);
        }
        if (body.contains("\"ok\":false") || body.contains("\"ok\": false")) {
            throw new IllegalStateException("Apps Script rejected email: " + body);
        }
        log.info("[Email/AppsScript] Sent OTP email to {} (status={})", toEmail, response.statusCode());
    }

    /** Gửi qua Brevo HTTP API (cổng 443 HTTPS) để tránh bị Render/Cloud chặn cổng SMTP 587 */
    private void sendViaBrevoApi(String toEmail, String subject, String htmlContent) throws Exception {
        String effectiveSender = StringUtils.hasText(senderEmail) ? senderEmail.trim() : "duongthidiemvi2004@gmail.com";
        Map<String, Object> payload = Map.of(
                "sender", Map.of("name", senderName, "email", effectiveSender),
                "to", List.of(Map.of("email", toEmail)),
                "subject", subject,
                "htmlContent", htmlContent
        );

        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(BREVO_API_URL))
                .timeout(Duration.ofSeconds(15))
                .header("api-key", brevoApiKey.trim())
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(objectMapper.writeValueAsString(payload), StandardCharsets.UTF_8))
                .build();

        HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new IllegalStateException("Brevo API returned HTTP " + response.statusCode() + ": " + response.body());
        }
        log.info("[Email/Brevo] Sent OTP email to {} (status={})", toEmail, response.statusCode());
    }

    private void sendViaSmtp(String toEmail, String subject, String htmlContent) throws Exception {
        String effectiveSender = StringUtils.hasText(senderEmail) ? senderEmail.trim() : "duongthidiemvi2004@gmail.com";
        MimeMessage message = mailSender.createMimeMessage();
        MimeMessageHelper helper = new MimeMessageHelper(
                message,
                MimeMessageHelper.MULTIPART_MODE_MIXED_RELATED,
                StandardCharsets.UTF_8.name()
        );

        helper.setFrom(effectiveSender, senderName);
        helper.setTo(toEmail);
        helper.setSubject(subject);
        helper.setText(htmlContent, true);

        mailSender.send(message);
        log.info("[Email/SMTP] Sent OTP email to {}", toEmail);
    }

    private String buildOtpHtmlContent(String otp) {
        return """
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <style>
                    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f8fafc; margin: 0; padding: 20px; color: #1e293b; }
                    .container { max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 16px; padding: 32px; box-shadow: 0 4px 16px rgba(0,0,0,0.06); border: 1px solid #e2e8f0; }
                    .header { text-align: center; margin-bottom: 24px; }
                    .logo { font-size: 28px; font-weight: 900; color: #ea580c; letter-spacing: 1px; }
                    .subtitle { font-size: 13px; color: #64748b; margin-top: 4px; }
                    .title { font-size: 18px; font-weight: 700; color: #0f172a; margin-bottom: 12px; }
                    .content { font-size: 14px; color: #475569; line-height: 1.6; margin-bottom: 24px; }
                    .otp-box { background: #fff7ed; border: 2px dashed #ea580c; border-radius: 12px; padding: 18px; text-align: center; margin: 20px 0; }
                    .otp-code { font-size: 34px; font-weight: 800; color: #ea580c; letter-spacing: 8px; }
                    .expiry-note { font-size: 12px; color: #ea580c; margin-top: 6px; font-weight: 600; }
                    .footer { font-size: 12px; color: #94a3b8; text-align: center; margin-top: 32px; border-top: 1px solid #f1f5f9; padding-top: 16px; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="header">
                        <div class="logo">SRAS</div>
                        <div class="subtitle">Hệ Thống Cứu Hộ Giao Thông Khẩn Cấp 24/7</div>
                    </div>
                    <div class="title">Xác thực địa chỉ Email</div>
                    <div class="content">
                        Xin chào,<br>
                        Bạn đang thực hiện liên kết hoặc cập nhật địa chỉ email này cho tài khoản SRAS của mình.
                        Vui lòng sử dụng mã xác thực OTP bên dưới để hoàn tất:
                    </div>
                    <div class="otp-box">
                        <div class="otp-code">%s</div>
                        <div class="expiry-note">⏱️ Mã có hiệu lực trong vòng 5 phút</div>
                    </div>
                    <div class="content" style="font-size: 13px; color: #64748b;">
                        ⚠️ <i>Lưu ý: Không chia sẻ mã này cho bất kỳ ai để đảm bảo an toàn cho tài khoản của bạn. Nếu bạn không thực hiện yêu cầu này, vui lòng bỏ qua email.</i>
                    </div>
                    <div class="footer">
                        © 2026 SRAS Rescue System • Hotline: 1900 6868<br>
                        Email hỗ trợ: support@sras.vn
                    </div>
                </div>
            </body>
            </html>
            """.formatted(otp);
    }
}
