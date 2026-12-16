package com.sras.backend;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class BackendApplication {

	public static void main(String[] args) {
		// Cho phép Basic Auth khi tunnel HTTPS qua HTTP Proxy có IP tĩnh (vd: Fixie / QuotaGuard cho PayOS Payout)
		System.setProperty("jdk.http.auth.tunneling.disabledSchemes", "");
		System.setProperty("jdk.http.auth.proxying.disabledSchemes", "");
		SpringApplication.run(BackendApplication.class, args);
	}

}
