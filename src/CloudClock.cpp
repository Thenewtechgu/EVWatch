#include "CloudClock.h"
#include <Arduino.h>
#include <WiFi.h>
#include <esp_random.h>
#include <lwip/sockets.h>
#include <mbedtls/ssl.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>
#include <mbedtls/x509_crt.h>
#include <sys/time.h>
#include <time.h>

namespace {
time_t utcEpoch(int year, int month, int day, int hour, int minute, int second) {
    // Days since 1970 for Gregorian calendar dates.
    year -= month <= 2;
    const int era = year / 400;
    const int yoe = year - era * 400;
    const int doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
    const int days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    return static_cast<time_t>(days) * 86400 + hour * 3600 + minute * 60 + second;
}

time_t utcEpoch(const mbedtls_x509_time& t) {
    return utcEpoch(t.year, t.mon, t.day, t.hour, t.min, t.sec);
}

struct Validity { time_t start = 1700000001; time_t end = INT64_MAX; };

int certificateCheck(void* context, mbedtls_x509_crt* cert, int, uint32_t* flags) {
    auto& validity = *static_cast<Validity*>(context);
    validity.start = max(validity.start, utcEpoch(cert->valid_from));
    validity.end = min(validity.end, utcEpoch(cert->valid_to));
    // Chain and hostname checks remain required. Check all certificate times
    // against the nonce-bound time proof before accepting the clock.
    *flags &= ~(MBEDTLS_X509_BADCERT_EXPIRED | MBEDTLS_X509_BADCERT_FUTURE);
    return 0;
}

int randomBytes(void*, unsigned char* bytes, size_t size) {
    esp_fill_random(bytes, size);
    return 0;
}

int sendBytes(void* context, const unsigned char* bytes, size_t size) {
    auto& socket = *static_cast<WiFiClient*>(context);
    const int sent = lwip_send(socket.fd(), bytes, size, MSG_DONTWAIT);
    if (sent >= 0) return sent;
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? MBEDTLS_ERR_SSL_WANT_WRITE : -1;
}

int receiveBytes(void* context, unsigned char* bytes, size_t size) {
    auto& socket = *static_cast<WiFiClient*>(context);
    const int received = lwip_recv(socket.fd(), bytes, size, MSG_DONTWAIT);
    if (received >= 0) return received;
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? MBEDTLS_ERR_SSL_WANT_READ : -1;
}

bool retryable(int result) {
    return result == MBEDTLS_ERR_SSL_WANT_READ || result == MBEDTLS_ERR_SSL_WANT_WRITE;
}

struct Tls {
    mbedtls_ssl_context ssl;
    mbedtls_ssl_config config;
    mbedtls_x509_crt ca;
    Tls() { mbedtls_ssl_init(&ssl); mbedtls_ssl_config_init(&config); mbedtls_x509_crt_init(&ca); }
    ~Tls() { mbedtls_ssl_free(&ssl); mbedtls_ssl_config_free(&config); mbedtls_x509_crt_free(&ca); }
};

String readHeader(const String& response, const char* name) {
    const size_t nameLength = strlen(name);
    int from = response.indexOf("\r\n") + 2;
    while (from >= 2 && from < static_cast<int>(response.length())) {
        const int end = response.indexOf("\r\n", from);
        if (end <= from) break;
        const String header = response.substring(from, end);
        if (strncasecmp(header.c_str(), name, nameLength) == 0) return header.substring(nameLength);
        from = end + 2;
    }
    return "";
}

void encodeHex(const uint8_t* bytes, size_t length, char* out) {
    constexpr char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < length; ++i) {
        out[i * 2] = digits[bytes[i] >> 4];
        out[i * 2 + 1] = digits[bytes[i] & 15];
    }
    out[length * 2] = 0;
}

time_t verifyClock(const String& headers, const char* nonce, const char* password) {
    const String stamp = readHeader(headers, "X-EVWatch-Time: ");
    const String proof = readHeader(headers, "X-EVWatch-Proof: ");
    if (stamp.length() != 10 || proof.length() != 64 || !headers.startsWith("HTTP/1.1 200 ")) return 0;
    for (size_t i = 0; i < stamp.length(); ++i) if (stamp[i] < '0' || stamp[i] > '9') return 0;
    uint8_t digest[32];
    char hashedKey[65], expected[65];
    if (mbedtls_sha256(reinterpret_cast<const uint8_t*>(password), strlen(password), digest, 0) != 0) return 0;
    encodeHex(digest, sizeof(digest), hashedKey);
    const String challenge = String(nonce) + ":" + stamp;
    const auto* algorithm = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    if (!algorithm || mbedtls_md_hmac(algorithm, reinterpret_cast<const uint8_t*>(hashedKey), 64,
            reinterpret_cast<const uint8_t*>(challenge.c_str()), challenge.length(), digest) != 0) return 0;
    encodeHex(digest, sizeof(digest), expected);
    unsigned difference = 0;
    for (size_t i = 0; i < 64; ++i) difference |= proof[i] ^ expected[i];
    return difference ? 0 : strtoll(stamp.c_str(), nullptr, 10);
}
}

const char* syncCloudClock(const char* rootCa, const char* apiUrl, const char* deviceId, const char* deviceKey) {
    const String url(apiUrl);
    if (!url.startsWith("https://")) return "invalid_endpoint";
    const int slash = url.indexOf('/', 8);
    if (slash < 0) return "invalid_endpoint";
    const String hostname = url.substring(8, slash);
    uint8_t random[16];
    char nonce[33];
    esp_fill_random(random, sizeof(random));
    encodeHex(random, sizeof(random), nonce);
    const String request = "POST " + url.substring(slash) + "?action=clock&deviceId=" + deviceId +
        "&nonce=" + nonce + " HTTP/1.1\r\nHost: " + hostname + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    WiFiClient socket;
    IPAddress address;
    if (WiFi.hostByName(hostname.c_str(), address) != 1) return "dns_failed";
    if (!socket.connect(address, 443, 2000)) return "tcp_443_failed";
    Tls tls;
    Validity validity;
    if (mbedtls_x509_crt_parse(&tls.ca, reinterpret_cast<const uint8_t*>(rootCa), strlen(rootCa) + 1) != 0 ||
        mbedtls_ssl_config_defaults(&tls.config, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM,
            MBEDTLS_SSL_PRESET_DEFAULT) != 0) return "tls_setup_failed";
    mbedtls_ssl_conf_authmode(&tls.config, MBEDTLS_SSL_VERIFY_REQUIRED);
    mbedtls_ssl_conf_ca_chain(&tls.config, &tls.ca, nullptr);
    mbedtls_ssl_conf_rng(&tls.config, randomBytes, nullptr);
    mbedtls_ssl_conf_verify(&tls.config, certificateCheck, &validity);
    if (mbedtls_ssl_setup(&tls.ssl, &tls.config) != 0 ||
        mbedtls_ssl_set_hostname(&tls.ssl, hostname.c_str()) != 0) return "tls_setup_failed";
    mbedtls_ssl_set_bio(&tls.ssl, &socket, sendBytes, receiveBytes, nullptr);
    const uint32_t start = millis();
    int result;
    do {
        result = mbedtls_ssl_handshake(&tls.ssl);
        if (retryable(result)) delay(10);
    } while (retryable(result) && millis() - start < 5000);
    if (mbedtls_ssl_get_verify_result(&tls.ssl)) return "certificate_verification_failed";
    if (retryable(result)) return "tls_timeout";
    if (result) return "tls_handshake_failed";
    size_t offset = 0;
    while (offset < request.length() && millis() - start < 5000) {
        result = mbedtls_ssl_write(&tls.ssl, reinterpret_cast<const uint8_t*>(request.c_str()) + offset,
            request.length() - offset);
        if (result > 0) offset += result;
        else if (retryable(result)) delay(10);
        else return "request_write_failed";
    }
    String headers;
    char chunk[256];
    while (offset == request.length() && millis() - start < 5000 && headers.length() < 4096) {
        result = mbedtls_ssl_read(&tls.ssl, reinterpret_cast<uint8_t*>(chunk), sizeof(chunk));
        if (result > 0) {
            headers.concat(chunk, result);
            if (headers.indexOf("\r\n\r\n") >= 0) {
                if (headers.startsWith("HTTP/1.1 401 ") || headers.startsWith("HTTP/1.1 403 "))
                    return "endpoint_access_denied";
                if (!headers.startsWith("HTTP/1.1 200 ")) return "endpoint_http_error";
                const time_t date = verifyClock(headers, nonce, deviceKey);
                if (!date) return "missing_or_invalid_time_proof";
                if (date < validity.start || date > validity.end) return "certificate_time_invalid";
                if (time(nullptr) <= 1700000000) {
                    const timeval value{date, 0};
                    return settimeofday(&value, nullptr) == 0 ? nullptr : "set_clock_failed";
                }
                return nullptr;
            }
        } else if (retryable(result)) delay(10);
        else return "response_read_failed";
    }
    return "response_incomplete";
}
