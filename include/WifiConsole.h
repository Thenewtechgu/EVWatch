#pragma once

#include <Arduino.h>
#include "CloudLogBuffer.h"
#include <WiFi.h>
#include <atomic>
#include <esp_random.h>
#include <lwip/sockets.h>
#include <mbedtls/md.h>
#include <time.h>
#include <sys/time.h>

// Native USB (USB-Serial/JTAG) log mirror; defined in main.cpp.
extern HWCDC usbSerial;

class WifiConsole : public Print {
public:
    static constexpr uint16_t port = 2323;

    bool begin() {
        server.begin();
        return static_cast<bool>(server);
    }

    void end() {
        disconnect();
        server.end();
    }

    CloudLogBuffer cloudLogs;

    // false (default): the USB Serial ports show only sensor, relay, alarm, charge, self-test and
    // boot lines. Serial `log all` / `log sensors` switches. Cloud logs always get everything.
    std::atomic<bool> verbose{false};

    using Print::write;
    size_t write(uint8_t byte) override { return write(&byte, 1); }

    size_t write(const uint8_t* data, size_t size) override {
        // A line's own tag decides whether Serial shows it; its continuation writes (e.g. the
        // newline from println) follow the same decision.
        if (size && (data[0] == '[' || data[0] == '>')) {
            // Teleplot lines (">") always show; firmware lines only when allowed in quiet mode.
            showOnSerial = data[0] == '>' || verbose.load() || conciseTag(data, size);
        }
        // Firmware messages start with a bracketed tag. Leave Teleplot data unchanged.
        if (size && data[0] == '[') {
            char stamp[48];
            struct timeval tv {};
            gettimeofday(&tv, nullptr);
            struct tm utc {};
            char base[32];
            if (tv.tv_sec > 1700000000 && gmtime_r(&tv.tv_sec, &utc) &&
                strftime(base, sizeof(base), "%Y-%m-%dT%H:%M:%S", &utc)) {
                snprintf(stamp, sizeof(stamp), "[%s.%03ldZ] ", base, static_cast<long>(tv.tv_usec / 1000));
            } else {
                const uint32_t uptime = millis();
                snprintf(stamp, sizeof(stamp), "[uptime %lu.%03lus] ",
                    static_cast<unsigned long>(uptime / 1000), static_cast<unsigned long>(uptime % 1000));
            }
            writeRaw(reinterpret_cast<const uint8_t*>(stamp), strlen(stamp));
        }
        return writeRaw(data, size);
    }

private:
    bool showOnSerial = true;

    static bool conciseTag(const uint8_t* data, size_t size) {
        static const char* const tags[] = {
            "[SENS]", "[RELAY", "[ALARM]", "[CHARGE]", "[SELFTEST]", "[BOOT]", "[SERIAL]", "[LOG]",
        };
        for (const char* tag : tags) {
            const size_t length = strlen(tag);
            if (size >= length && memcmp(data, tag, length) == 0) return true;
        }
        return false;
    }

    size_t writeRaw(const uint8_t* data, size_t size) {
        cloudLogs.capture(data, size);
        if (authenticated.load()) {
            portENTER_CRITICAL(&lock);
            for (size_t i = 0; i < size && used < sizeof(buffer); ++i) {
                buffer[(head + used) % sizeof(buffer)] = data[i];
                ++used;
            }
            portEXIT_CRITICAL(&lock);
        }
        // Mirror to the native USB port too, so logs show on whichever USB-C cable is plugged in.
        // Its TX timeout is 0, so nothing blocks when no monitor is open.
        if (!showOnSerial) return size;
        if (HWCDC::isConnected()) usbSerial.write(data, size);
        return Serial.write(data, size);
    }

public:
    void service(const char* password) {
        if (!client || !client.connected()) {
            disconnect();
            client = server.accept();
            if (!client) return;
            client.setNoDelay(true);
            uint8_t random[16], digest[32];
            char nonce[33];
            esp_fill_random(random, sizeof(random));
            hexEncode(random, sizeof(random), nonce);
            const auto* algorithm = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
            if (!algorithm || mbedtls_md_hmac(algorithm, reinterpret_cast<const uint8_t*>(password),
                    strlen(password), reinterpret_cast<const uint8_t*>(nonce), strlen(nonce), digest) != 0) {
                disconnect();
                return;
            }
            hexEncode(digest, sizeof(digest), expected);
            authStarted = millis();
            client.printf("EVWATCH/1 %s\n", nonce);
        }
        if (!authenticated.load()) {
            if (millis() - authStarted >= 5000) {
                disconnect();
                return;
            }
            while (client.available()) {
                const int byte = client.read();
                if (byte == '\n') {
                    unsigned diff = receivedLength ^ 64U;
                    for (size_t i = 0; i < 64; ++i) diff |= received[i] ^ expected[i];
                    if (diff != 0) {
                        disconnect();
                        return;
                    }
                    client.print("OK\n");
                    authenticated.store(true);
                    break;
                }
                if (byte < 0 || receivedLength >= 64) {
                    disconnect();
                    return;
                }
                received[receivedLength++] = static_cast<char>(byte);
            }
            if (!authenticated.load()) return;
        }
        // This stream is read-only. Close the socket if a client tries to send commands.
        if (client.available()) {
            disconnect();
            return;
        }

        uint8_t chunk[512];
        portENTER_CRITICAL(&lock);
        const size_t count = min(used, sizeof(chunk));
        for (size_t i = 0; i < count; ++i) chunk[i] = buffer[(head + i) % sizeof(buffer)];
        portEXIT_CRITICAL(&lock);
        if (!count) return;
        const int sent = send(client.fd(), chunk, count, MSG_DONTWAIT);
        if (sent < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
            disconnect();
        } else if (sent > 0) {
            portENTER_CRITICAL(&lock);
            head = (head + sent) % sizeof(buffer);
            used -= sent;
            portEXIT_CRITICAL(&lock);
        }
    }

private:
    static void hexEncode(const uint8_t* data, size_t size, char* out) {
        constexpr char digits[] = "0123456789abcdef";
        for (size_t i = 0; i < size; ++i) {
            out[i * 2] = digits[data[i] >> 4];
            out[i * 2 + 1] = digits[data[i] & 0xf];
        }
        out[size * 2] = '\0';
    }

    void disconnect() {
        authenticated.store(false);
        client.stop();
        portENTER_CRITICAL(&lock);
        head = used = 0;
        portEXIT_CRITICAL(&lock);
        receivedLength = 0;
        memset(received, 0, sizeof(received));
    }

    WiFiServer server{port, 1};
    WiFiClient client;
    std::atomic<bool> authenticated{false};
    portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
    uint8_t buffer[4096];
    size_t head = 0, used = 0, receivedLength = 0;
    uint32_t authStarted = 0;
    char expected[65]{}, received[64]{};
};
