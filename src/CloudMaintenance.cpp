#include "CloudMaintenance.h"
#include "CloudClock.h"
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_ota_ops.h>
#include <esp_app_format.h>
#include <mbedtls/base64.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>

#if __has_include("EvWatchOtaTrust.h")
#include "EvWatchOtaTrust.h"
#else
#define EVWATCH_OTA_PUBLIC_KEY ""
#endif

static_assert(EVWATCH_FIRMWARE_VERSION > 0 && EVWATCH_FIRMWARE_VERSION <= INT32_MAX);
#if CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
extern "C" bool verifyRollbackLater() { return true; }
#endif

namespace {
constexpr char board[] = "evwatch-esp32-s3-n16r8";
struct ImageIdentity {
    char marker[8];
    uint32_t version;
    char boardName[24];
};
static_assert(sizeof(ImageIdentity) == 36);
constexpr size_t imageIdentityOffset = sizeof(esp_image_header_t) +
    sizeof(esp_image_segment_header_t) + sizeof(esp_app_desc_t);

__attribute__((used, section(".rodata_custom_desc")))
const ImageIdentity imageIdentity{"EVWOTA1", EVWATCH_FIRMWARE_VERSION,
#if defined(CONFIG_IDF_TARGET_ESP32S3)
    "evwatch-esp32-s3-n16r8"
#else
    "evwatch-esp32-c3"
#endif
};
constexpr char publicKey[] = EVWATCH_OTA_PUBLIC_KEY;
constexpr uint32_t minEpoch = 1700000000;
constexpr uint32_t pollMs = 15000, logMs = 10000;
constexpr size_t maxImageSize = 6553600;

class BoundedResponse : public Stream {
public:
    using Print::write;
    size_t write(uint8_t byte) override { return write(&byte, 1); }
    size_t write(const uint8_t* data, size_t size) override {
        if (size > sizeof(bytes) - length) return 0;
        memcpy(bytes + length, data, size);
        length += size;
        return size;
    }
    int available() override { return 0; }
    int read() override { return -1; }
    int peek() override { return -1; }
    char bytes[4096];
    size_t length = 0;
};

bool decodeHash(const char* text, uint8_t* out) {
    if (strlen(text) != 64) return false;
    constexpr char alphabet[] = "0123456789abcdef";
    for (size_t i = 0; i < 32; ++i) {
        const char* upper = strchr(alphabet, text[i * 2]);
        const char* lower = strchr(alphabet, text[i * 2 + 1]);
        if (!upper || !lower) return false;
        out[i] = ((upper - alphabet) << 4) | (lower - alphabet);
    }
    return true;
}
}

void CloudMaintenance::begin(const char* ca, const char* endpoint) {
    // Keep the descriptor in the linked image, even with section garbage collection.
    asm volatile("" : : "r" (&imageIdentity));
    rootCa = ca;
    apiUrl = endpoint;
    identities = xQueueCreate(1, sizeof(Identity));
    journalMutex = xSemaphoreCreateMutex();
    esp_ota_img_states_t state;
    pendingVerify = esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
        state == ESP_OTA_IMG_PENDING_VERIFY;
#if CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
    rollbackConfigured = true;
#endif
    if (!journalMutex || !journalStore.begin("evwatch_ota", false)) {
        gate.store(Locked);
        log.println("[CLOUD] OTA journal unavailable. Charging inhibited.");
        if (pendingVerify && esp_ota_check_rollback_is_possible()) esp_ota_mark_app_invalid_rollback_and_reboot();
        return;
    }

    const Journal journal = loadJournal();
    if ((journal.result == Staged && journal.target != installedVersion) ||
        (journal.result == Installed && journal.target > installedVersion)) {
        saveResult(RolledBack, journal.target, true);
        gate.store(Locked);
        if (pendingVerify && esp_ota_check_rollback_is_possible()) esp_ota_mark_app_invalid_rollback_and_reboot();
        pendingVerify = false; // A version mismatch must never be marked valid.
    } else if (journal.result == Downloading) {
        saveResult(Failed, journal.target, true);
        gate.store(Locked);
    } else if (pendingVerify || journal.result == Staged || journal.locked) {
        gate.store(Locked);
    }

    if (pendingVerify || (journal.result == Staged && journal.target == installedVersion)) {
        pendingBootSince.store(millis() | 1U);
    }
    const Journal current = loadJournal();
    log.printf("[CLOUD] Firmware version=%lu target=%lu ota_result=%s rollback_build=%d charging_inhibited=%d\n",
        static_cast<unsigned long>(installedVersion), static_cast<unsigned long>(current.target),
        resultName(current.result), rollbackConfigured, inhibitsCharging());
    if (!identities || xTaskCreate(task, "cloud-maintenance", 14336, this, 1, nullptr) != pdPASS) {
        log.println("[CLOUD] Could not start cloud worker.");
        if (identities) {
            vQueueDelete(identities);
            identities = nullptr;
        }
    }
}

CloudMaintenance::Journal CloudMaintenance::loadJournal() {
    Journal journal{};
    xSemaphoreTake(journalMutex, portMAX_DELAY);
    const size_t length = journalStore.getBytesLength("state");
    if (length) {
        if (length != sizeof(journal) ||
            journalStore.getBytes("state", &journal, sizeof(journal)) != sizeof(journal) ||
            journal.result > PendingValidation || journal.target > INT32_MAX || journal.locked > 1) {
            journal = {0, Failed, true};
        }
    }
    xSemaphoreGive(journalMutex);
    return journal;
}

bool CloudMaintenance::saveResult(Result result, uint32_t target, bool locked) {
    const Journal journal{target, result, locked};
    xSemaphoreTake(journalMutex, portMAX_DELAY);
    const bool saved = journalStore.putBytes("state", &journal, sizeof(journal)) == sizeof(journal);
    xSemaphoreGive(journalMutex);
    return saved;
}

void CloudMaintenance::finishBoot(bool healthy) {
    const uint32_t since = pendingBootSince.load();
    if (!since || !journalMutex) return;
    const Journal journal = loadJournal();
    const bool cloudBoot = journal.result == Staged && journal.target == installedVersion;
    const uint32_t elapsed = millis() - (since & ~1U);
    if (elapsed >= 5000 && healthy && (!cloudBoot || contactOpen.load())) {
        if (pendingVerify && esp_ota_mark_app_valid_cancel_rollback() != ESP_OK) return;
        pendingVerify = false;
        if (cloudBoot && !saveResult(Installed, journal.target, false)) return;
        pendingBootSince.store(0);
        if (!journal.locked || cloudBoot) gate.store(Idle);
        log.println("[OTA] Boot self-test passed.");
    } else if (elapsed >= 60000) {
        pendingBootSince.store(0);
        saveResult(Failed, journal.target, true);
        log.println("[OTA] Boot self-test failed. Charging inhibited.");
        if (pendingVerify && esp_ota_check_rollback_is_possible()) {
            saveResult(Staged, journal.target, true);
            esp_ota_mark_app_invalid_rollback_and_reboot();
            // A return means the bootloader could not select the previous image.
            saveResult(Failed, journal.target, true);
        }
    }
}

bool CloudMaintenance::service(const char* deviceId, const char* key, bool connected,
                               bool relayOpen, bool outputOff, bool idle, bool bootHealthy, bool lanUpdating) {
    contactOpen.store(relayOpen);
    commandedOn.store(!outputOff);
    const bool allowed = connected && relayOpen && outputOff && idle && !lanUpdating;
    safeInstall.store(allowed);

    // No storage or network call is made on the normal sensor/control loop.
    Gate expected = Requested;
    const bool granted = gate.compare_exchange_strong(expected, allowed ? Granted : Idle) && allowed;
    // The worker watches the boot-health sample and owns the persistent journal.
    bootHealth.store(bootHealthy);
    Identity identity{};
    const bool usable = connected && strlen(key) == 64 && strlen(deviceId) < sizeof(identity.id);
    if (usable) {
        strlcpy(identity.id, deviceId, sizeof(identity.id));
        strlcpy(identity.key, key, sizeof(identity.key));
    }
    cloudConnected.store(usable);
    if (identities && memcmp(&identity, &lastIdentity, sizeof(identity)) != 0) {
        xQueueOverwrite(identities, &identity);
        lastIdentity = identity;
    }
    return granted;
}

bool CloudMaintenance::acknowledgeRecovery(bool relayOpen) {
    if (!journalMutex || gate.load() != Locked || pendingBootSince.load() || !relayOpen) {
        log.println("[OTA] Recovery requires a confirmed open relay and no pending boot validation.");
        return false;
    }
    const Journal journal = loadJournal();
    if (saveResult(journal.result, journal.target, false)) {
        gate.store(Idle);
        log.println("[OTA] Recovery acknowledged. A new charging request is required.");
        return true;
    }
    return false;
}

void CloudMaintenance::task(void* instance) {
    static_cast<CloudMaintenance*>(instance)->run();
}

void CloudMaintenance::run() {
    Identity device{};
    uint32_t lastLogs = millis() - logMs, lastPoll = millis() - pollMs;
    constexpr uint32_t clockRetryMs = 5000;
    uint32_t lastClock = 0;
    bool attemptedClock = false;
    bool hadIdentity = false;
    while (true) {
        finishBoot(bootHealth.load());
        Identity next{};
        if (xQueueReceive(identities, &next, 0) == pdTRUE) {
            // Preserve the boot log for the first owner, but never send one owner's buffered
            // logs under a different pairing key.
            if (next.key[0]) {
                if (!hadIdentity || strcmp(device.key, next.key) != 0) {
                    if (hadIdentity) buffer.clear();
                    attemptedClock = false;
                }
                device = next;
                hadIdentity = true;
                lastPoll = millis() - pollMs;
            }
        }
        if (cloudConnected.load() && device.key[0] && WiFi.status() == WL_CONNECTED && rootCa[0]) {
            const uint32_t now = millis();
            if (time(nullptr) <= minEpoch &&
                (!attemptedClock || now - lastClock >= clockRetryMs)) {
                attemptedClock = true;
                log.println("[CLOCK] Trying authenticated HTTPS fallback.");
                const char* failure = syncCloudClock(rootCa, apiUrl, device.id, device.key);
                if (failure) log.printf("[CLOCK] HTTPS fallback failed: %s\n", failure);
                else log.println("[CLOCK] Synced over HTTPS.");
                lastClock = millis();
            }
            if (time(nullptr) > minEpoch) {
                attemptedClock = false;
                if (now - lastLogs >= logMs) {
                    lastLogs = now;
                    sendLogs(device);
                }
                if (now - lastPoll >= pollMs) {
                    lastPoll = now;
                    checkFirmware(device);
                }
            }
        } else {
            attemptedClock = false;
        }
        delay(100);
    }
}

bool CloudMaintenance::post(const char* action, const Identity& device, JsonDocument& payload, JsonDocument* response) {
    WiFiClientSecure client;
    client.setCACert(rootCa);
    client.setHandshakeTimeout(4);
    HTTPClient http;
    http.useHTTP10(true);
    http.setConnectTimeout(3000);
    http.setTimeout(4000);
    if (!http.begin(client, String(apiUrl) + "?action=" + action)) return false;
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Id", device.id);
    http.addHeader("X-API-Key", device.key);
    String body;
    serializeJson(payload, body);
    const int status = http.POST(body);
    const bool success = status >= 200 && status < 300;
    bool parsed = !response;
    if (success && response && http.getSize() <= 4096) {
        BoundedResponse body;
        const int count = http.writeToStream(&body);
        parsed = count > 0 && !deserializeJson(*response, body.bytes, body.length);
    }
    return success && parsed;
}

void CloudMaintenance::sendLogs(const Identity& device) {
    char text[4096];
    size_t prefix = 0;
    const auto batch = buffer.peek(text + 64, sizeof(text) - 65);
    if (batch.dropped) prefix = snprintf(text, 64, "[CLOUD] Dropped %lu buffered log bytes.\n",
        static_cast<unsigned long>(batch.dropped));
    if (!batch.length && !prefix) return;
    memmove(text + prefix, text + 64, batch.length);
    text[prefix + batch.length] = '\0';
    JsonDocument payload;
    payload["text"] = text;
    if (post("logs", device, payload)) buffer.acknowledge(batch);
}

const char* CloudMaintenance::resultName(Result result) {
    constexpr const char* results[] = {"idle", "downloading", "failed", "staged", "installed",
        "rolled_back", "rejected", "pending_validation"};
    return results[result];
}

void CloudMaintenance::checkFirmware(const Identity& device) {
    const Journal journal = loadJournal();
    JsonDocument report, response;
    report["installed"] = installedVersion;
    report["target"] = journal.target;
    report["result"] = resultName(pendingBootSince.load() ? PendingValidation : journal.result);
    report["rollback"] = rollbackConfigured;
    report["relayOpen"] = contactOpen.load();
    report["commandedOn"] = commandedOn.load();
#if defined(CONFIG_IDF_TARGET_ESP32S3)
    report["acceptUpdates"] = publicKey[0] && gate.load() == Idle && safeInstall.load();
#else
    report["acceptUpdates"] = false;
#endif
    if (!post("firmware", device, report, &response)) return;
    const JsonObjectConst update = response["update"].as<JsonObjectConst>();
    if (update.isNull() || !report["acceptUpdates"].as<bool>()) return;

    Offer offer{};
    if (!validateOffer(update, device, offer) || offer.version <= journal.target) {
        if (offer.version > max(journal.target, installedVersion)) saveResult(Rejected, offer.version, false);
        log.println("[OTA] Rejected cloud release: invalid signature or incompatible manifest.");
        return;
    }
    if (!safeInstall.load()) return;
    Gate expected = Idle;
    if (!gate.compare_exchange_strong(expected, Requested)) return;
    const uint32_t requestedAt = millis();
    while (gate.load() == Requested && millis() - requestedAt < 2000) delay(20);
    expected = Requested;
    gate.compare_exchange_strong(expected, Idle);
    if (gate.load() != Granted) return;

    if (!saveResult(Downloading, offer.version, true)) {
        gate.store(Locked);
        log.println("[OTA] Journal write failed. Charging inhibited.");
        return;
    }
    report["target"] = offer.version;
    report["result"] = "downloading";
    report["acceptUpdates"] = false;
    post("firmware", device, report);
    log.printf("[OTA] Downloading firmware version %lu. Charging inhibited.\n", static_cast<unsigned long>(offer.version));
    if (download(offer)) {
        report["result"] = "staged";
        log.println("[OTA] Signed image verified and staged. Rebooting.");
        post("firmware", device, report);
        ESP.restart();
    }
    saveResult(Failed, offer.version, true);
    gate.store(Locked);
    log.println("[OTA] Transfer failed. Previous firmware stays active; charging inhibited.");
}

bool CloudMaintenance::validateOffer(JsonObjectConst update, const Identity& device, Offer& offer) {
    if (!update["version"].is<uint32_t>()) return false;
    offer.version = update["version"].as<uint32_t>();
    const char* targetBoard = update["board"] | "";
    const char* digest = update["sha256"] | "";
    const char* signature = update["signature"] | "";
    offer.size = update["size"] | 0U;
    offer.url = update["url"] | "";
    const String endpoint(apiUrl);
    const String origin = endpoint.substring(0, endpoint.indexOf('/', 8));
    if (offer.version <= installedVersion || offer.version > INT32_MAX || strcmp(board, targetBoard) != 0 ||
        offer.size == 0 || offer.size > maxImageSize || !decodeHash(digest, offer.hash) ||
        offer.url.length() > 1024 || !offer.url.startsWith(origin + "/storage/v1/object/sign/evwatch-firmware/")) return false;

    char manifest[224];
    const int length = snprintf(manifest, sizeof(manifest), "EVWATCH-OTA/1\n%s\n%s\n%lu\n%lu\n%s\n",
        device.id, board, static_cast<unsigned long>(offer.version), static_cast<unsigned long>(offer.size), digest);
    if (length < 0 || length >= sizeof(manifest)) return false;
    uint8_t signedHash[32], der[80];
    size_t derLength = 0;
    if (mbedtls_sha256(reinterpret_cast<const uint8_t*>(manifest), length, signedHash, 0) != 0 ||
        mbedtls_base64_decode(der, sizeof(der), &derLength, reinterpret_cast<const uint8_t*>(signature), strlen(signature)) != 0) return false;
    mbedtls_pk_context key;
    mbedtls_pk_init(&key);
    const bool verified = mbedtls_pk_parse_public_key(&key, reinterpret_cast<const uint8_t*>(publicKey), sizeof(publicKey)) == 0 &&
        mbedtls_pk_can_do(&key, MBEDTLS_PK_ECDSA) &&
        mbedtls_pk_verify(&key, MBEDTLS_MD_SHA256, signedHash, sizeof(signedHash), der, derLength) == 0;
    mbedtls_pk_free(&key);
    return verified;
}

bool CloudMaintenance::download(const Offer& offer) {
    if (!safeInstall.load()) return false;
    const esp_partition_t* slot = esp_ota_get_next_update_partition(nullptr);
    if (!slot || slot == esp_ota_get_running_partition() || offer.size > slot->size) return false;
    WiFiClientSecure client;
    client.setCACert(rootCa);
    client.setHandshakeTimeout(4);
    HTTPClient http;
    http.setConnectTimeout(3000);
    http.setTimeout(4000);
    if (!http.begin(client, offer.url) || http.GET() != 200 || http.getSize() != offer.size) return false;

    esp_ota_handle_t handle;
    if (!safeInstall.load() || esp_ota_begin(slot, OTA_WITH_SEQUENTIAL_WRITES, &handle) != ESP_OK) return false;
    auto& stream = http.getStream();
    uint8_t chunk[1024], digest[32];
    mbedtls_sha256_context hash;
    mbedtls_sha256_init(&hash);
    bool ok = mbedtls_sha256_starts(&hash, 0) == 0;
    size_t offset = 0;
    uint32_t lastByte = millis(), began = lastByte;
    while (ok && offset < offer.size && safeInstall.load() && WiFi.status() == WL_CONNECTED &&
           millis() - lastByte < 5000 && millis() - began < 180000) {
        const int available = stream.available();
        if (available <= 0) {
            if (!http.connected()) break;
            delay(15);
            continue;
        }
        const size_t len = min(offer.size - offset, min(sizeof(chunk), static_cast<size_t>(available)));
        const int read = stream.read(chunk, len);
        if (read <= 0) break;
        ok = mbedtls_sha256_update(&hash, chunk, read) == 0 &&
            esp_ota_write(handle, chunk, read) == ESP_OK;
        offset += read;
        lastByte = millis();
    }
    ok = ok && offset == offer.size && safeInstall.load() &&
        mbedtls_sha256_finish(&hash, digest) == 0 && memcmp(digest, offer.hash, sizeof(digest)) == 0;
    mbedtls_sha256_free(&hash);
    if (!ok) {
        esp_ota_abort(handle);
        return false;
    }
    if (esp_ota_end(handle) != ESP_OK || !safeInstall.load()) return false;
    ImageIdentity candidate{};
    if (offer.size < imageIdentityOffset + sizeof(candidate) ||
        esp_partition_read(slot, imageIdentityOffset, &candidate, sizeof(candidate)) != ESP_OK ||
        memcmp(candidate.marker, imageIdentity.marker, sizeof(candidate.marker)) != 0 ||
        memcmp(candidate.boardName, imageIdentity.boardName, sizeof(candidate.boardName)) != 0 ||
        candidate.version != offer.version || !safeInstall.load() ||
        !saveResult(Staged, offer.version, true)) return false;
    return esp_ota_set_boot_partition(slot) == ESP_OK;
}
