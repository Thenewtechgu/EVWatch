#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <Wire.h>
#include <time.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>
#include <Adafruit_MLX90614.h>
#include <Adafruit_SGP30.h>
#include <atomic>
#include <driver/gpio.h>
#include <esp_random.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>

#if __has_include("EvWatchConfig.h")
#include "EvWatchConfig.h"
#endif

#ifndef EVWATCH_RELAY_PIN
#define EVWATCH_RELAY_PIN -1
#define EVWATCH_BUZZER_PIN -1
#define EVWATCH_GREEN_PIN -1
#define EVWATCH_YELLOW_PIN -1
#define EVWATCH_RED_PIN -1
#define EVWATCH_ROOT_CA ""
#endif

#if defined(CONFIG_IDF_TARGET_ESP32S3)
const int PIN_SDA = 8, PIN_SCL = 9, PIN_MQ135 = 4, PIN_RESET_BTN = 0, PIN_LED = 48;
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
const int PIN_SDA = 6, PIN_SCL = 7, PIN_MQ135 = 3, PIN_RESET_BTN = 9, PIN_LED = 8;
#else
#error "Define the sensor and button pins for your board"
#endif

static const char INGEST_URL[] = "https://wmzdkwdzdmliknvpznuw.supabase.co/functions/v1/ingest";
static const char CONTROL_URL[] = "https://wmzdkwdzdmliknvpznuw.supabase.co/functions/v1/ingest?action=charging";
static const char SERVICE_UUID[] = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
static const char WIFI_LIST_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
static const char CREDS_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26a9";
static const char STATUS_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26aa";
static const char ROOT_CA[] = EVWATCH_ROOT_CA;
constexpr uint32_t SAMPLE_MS = 1000, CONTROL_POLL_MS = 1000, TELEMETRY_UPLOAD_MS = 1000;
constexpr uint32_t MAX_LEASE_MS = 15000, WIFI_RECOVERY_MS = 20000;
constexpr uint32_t SENSOR_MAX_AGE_MS = 15000, PROVISION_WINDOW_MS = 5 * 60 * 1000;
constexpr uint32_t STATUS_INTERVAL_MS = 5000, LED_PULSE_MS = 120, LED_GAP_MS = 80;
constexpr int BUFFER_CAPACITY = 30;
constexpr int RELAY_ON = LOW, RELAY_OFF = HIGH;

struct Reading { uint32_t t; float rTemp, temp; int mq135, tvocs, status; };
struct Credentials {
    char ssid[33];
    char password[65];
    char key[65];
};
enum class Alarm { Auto, Green, Yellow, Red };
struct HttpResult { const char* outcome = "not_sent"; int code = 0; };
struct SensorText {
    char ambient[16] = "unavailable";
    char object[16] = "unavailable";
    char mq[16] = "unavailable";
    char tvoc[16] = "unavailable";
};


Preferences prefs;
Adafruit_MLX90614 mlx;
Adafruit_SGP30 sgp;
constexpr uint32_t SGP30_MEASUREMENT_INTERVAL_MS = 1000;
constexpr uint32_t SGP30_FIRST_LIVE_MEASUREMENT_MS = 16000;
QueueHandle_t credentialQueue = nullptr;
NimBLECharacteristic *chWifi = nullptr, *chStatus = nullptr;

String deviceName, wifiSsid, wifiPassword, deviceKey;
char controlSession[33];
int lastReportedRelay = -1;
bool relayChangeOnlySupported = false;
Reading readings[BUFFER_CAPACITY];
Reading sensorSnapshot{};
bool sensorSnapshotAvailable = false, snapshotHasTvoc = false;
bool sampleCollected = false;
uint32_t sensorSampleAt = 0;
HttpResult lastHeartbeat, lastTelemetry;
// Share only short copies with the diagnostics task.
portMUX_TYPE diagnosticsLock = portMUX_INITIALIZER_UNLOCKED;
std::atomic<uint32_t> pendingLedPulses{0};
int readingCount = 0, lastTvoc = 0;
bool mlxPresent = false, sgpPresent = false, sgpHealthy = false;
bool sgpWarmingUp = false;
uint32_t sgpInitializedAt = 0;
std::atomic<bool> bleRunning{false};
bool wifiScanning = false, joiningWifi = false;
bool outputsValid = false, controlTaskRunning = false, relayReadbackEnabled = false;
uint32_t bleDeadline = 0, wifiDeadline = 0, nextSample = 0;
uint32_t nextControlPoll = 0, nextTelemetryUpload = 0, lastIaq = 0, wifiOfflineSince = 0;
Credentials candidate{};
std::atomic<bool> rescanRequested{false}, restartAdvertising{false};

std::atomic<uint32_t> leaseUntil{0}, lastSafeSample{0};
std::atomic<int> sensorStatus{0};
std::atomic<bool> chargeOutputOn{false}, cutoffLatched{false}, provisioning{true};
std::atomic<bool> newSessionRequired{false}, acceptCredentials{false};
std::atomic<Alarm> serialAlarm{Alarm::Auto};

bool due(uint32_t now, uint32_t deadline) {
    return static_cast<int32_t>(now - deadline) >= 0;
}

void newControlSession() {
    leaseUntil.store(0);
    lastReportedRelay = -1;
    newSessionRequired.store(false);
    uint8_t bytes[16];
    esp_fill_random(bytes, sizeof(bytes));
    for (size_t i = 0; i < sizeof(bytes); ++i) {
        snprintf(controlSession + (2 * i), 3, "%02x", static_cast<unsigned>(bytes[i]));
    }
}

bool validOutputs() {
    const int pins[] = { EVWATCH_RELAY_PIN, EVWATCH_BUZZER_PIN,
        EVWATCH_GREEN_PIN, EVWATCH_YELLOW_PIN, EVWATCH_RED_PIN };
    for (size_t i = 0; i < sizeof(pins) / sizeof(pins[0]); ++i) {
        const int pin = pins[i];
        if (pin == -1) continue;
        if (!GPIO_IS_VALID_OUTPUT_GPIO(pin) || pin == PIN_SDA || pin == PIN_SCL ||
            pin == PIN_MQ135 || pin == PIN_RESET_BTN || pin == PIN_LED) return false;
        for (size_t j = 0; j < i; ++j) {
            if (pin == pins[j]) return false;
        }
    }
    return true;
}

void initOutput(int pin, int offLevel) {
    if (pin < 0) return;
    // Set the inactive latch before enabling output.
    gpio_set_level(static_cast<gpio_num_t>(pin), offLevel);
    gpio_set_direction(static_cast<gpio_num_t>(pin), GPIO_MODE_OUTPUT);
}

void setOutput(int pin, int level) {
    if (pin >= 0) gpio_set_level(static_cast<gpio_num_t>(pin), level);
}

bool canCharge(uint32_t now) {
    const uint32_t sample = lastSafeSample.load();
    return outputsValid && EVWATCH_RELAY_PIN >= 0 && !provisioning.load() &&
        !cutoffLatched.load() && !newSessionRequired.load() &&
        sensorStatus.load() == 1 && sample != 0 &&
        now - sample < SENSOR_MAX_AGE_MS;
}

SensorText sensorText(const Reading& sample, bool haveTvoc) {
    SensorText values;
    if (isfinite(sample.rTemp)) snprintf(values.ambient, sizeof(values.ambient), "%.1f", sample.rTemp);
    if (isfinite(sample.temp)) snprintf(values.object, sizeof(values.object), "%.1f", sample.temp);
    snprintf(values.mq, sizeof(values.mq), "%d", sample.mq135);
    if (haveTvoc) snprintf(values.tvoc, sizeof(values.tvoc), "%d", sample.tvocs);
    return values;
}

void printStatus() {
    portENTER_CRITICAL(&diagnosticsLock);
    const Reading sample = sensorSnapshot;
    const bool haveSample = sampleCollected, haveTvoc = snapshotHasTvoc;
    const uint32_t sampledAt = sensorSampleAt;
    const HttpResult heartbeat = lastHeartbeat, telemetry = lastTelemetry;
    portEXIT_CRITICAL(&diagnosticsLock);

    const uint32_t now = millis();
    char age[16] = "unavailable";
    if (haveSample) snprintf(age, sizeof(age), "%lu", static_cast<unsigned long>(now - sampledAt));
    const SensorText values = haveSample ? sensorText(sample, haveTvoc) : SensorText{};

    const uint32_t deadline = leaseUntil.load();
    const uint32_t leaseMs = deadline != 0 && !due(now, deadline) ? deadline - now : 0;
    const char* gpioLevel = "unavailable";
    if (relayReadbackEnabled) {
        gpioLevel = gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN)) ? "HIGH" : "LOW";
    }
    const wl_status_t wifi = WiFi.status();
    Serial.printf("[STATUS] wifi=%s(%d) clock=%s ble=%d provisioning=%d ready=%d "
        "heartbeat=%s(%d) telemetry=%s(%d) lease_ms=%lu relay_cmd=%s relay_gpio=%d gpio_level=%s "
        "cutoff=%d sample_age_ms=%s ambient_c=%s object_c=%s mq135_raw=%s tvoc_ppb=%s\n",
        wifi == WL_CONNECTED ? "connected" : "offline", static_cast<int>(wifi),
        time(nullptr) > 1700000000 ? "synced" : "waiting", bleRunning.load(), provisioning.load(),
        canCharge(now), heartbeat.outcome, heartbeat.code, telemetry.outcome, telemetry.code,
        static_cast<unsigned long>(leaseMs), chargeOutputOn.load() ? "on" : "off",
        EVWATCH_RELAY_PIN, gpioLevel, cutoffLatched.load(), age, values.ambient, values.object, values.mq, values.tvoc);
}

void diagnosticsTask(void*) {
    uint32_t nextStatus = millis() + STATUS_INTERVAL_MS;
    uint32_t ledDeadline = millis();
    bool pulsing = false;
    uint32_t lastColor = UINT32_MAX;

    while (true) {
        const uint32_t now = millis();
        if (due(now, ledDeadline)) {
            if (pulsing) {
                pulsing = false;
                ledDeadline = now + LED_GAP_MS;
            } else if (pendingLedPulses.load() != 0) {
                pendingLedPulses.fetch_sub(1);
                pulsing = true;
                ledDeadline = now + LED_PULSE_MS;
            } else {
                ledDeadline = now;
            }
        }

        const bool cutoff = cutoffLatched.load();
        uint32_t color = 0x180000;
        if (pulsing) color = cutoff ? 0x600000 : 0x303030;
        else if (!cutoff && provisioning.load()) color = 0x000018;
        else if (!cutoff && WiFi.status() == WL_CONNECTED) color = 0x001800;
        if (color != lastColor) {
            lastColor = color;
            rgbLedWrite(PIN_LED, color >> 16, (color >> 8) & 0xff, color & 0xff);
        }

        if (due(now, nextStatus)) {
            nextStatus = now + STATUS_INTERVAL_MS;
            printStatus();
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}

void chargingTask(void*) {
    bool wasOn = false;
    while (true) {
        const uint32_t now = millis();
        const int status = sensorStatus.load();
        const Alarm test = serialAlarm.load();
        const uint32_t deadline = leaseUntil.load();
        const bool leaseValid = deadline != 0 && !due(now, deadline);
        if (status == 3 || test == Alarm::Red ||
            (wasOn && !provisioning.load() && !canCharge(now))) {
            cutoffLatched.store(true);
        }
        if (wasOn && deadline != 0 && !leaseValid) {
            newSessionRequired.store(true);
        }

        const bool on = leaseValid && canCharge(now);
        setOutput(EVWATCH_RELAY_PIN, on ? RELAY_ON : RELAY_OFF);
        chargeOutputOn.store(on);
        wasOn = on;

        const bool red = cutoffLatched.load();
        const bool yellow = !red && (status == 2 || test == Alarm::Yellow);
        const bool green = !red && !yellow && (on || test == Alarm::Green);
        setOutput(EVWATCH_RED_PIN, red ? HIGH : LOW);
        setOutput(EVWATCH_YELLOW_PIN, yellow ? HIGH : LOW);
        setOutput(EVWATCH_GREEN_PIN, green ? HIGH : LOW);
        setOutput(EVWATCH_BUZZER_PIN, red || (yellow && (now / 250U) % 2 == 0) ? HIGH : LOW);
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}

void resetSavedSettings() {
    provisioning.store(true);
    leaseUntil.store(0);
    if (!prefs.clear()) {
        Serial.println("[RESET] Could not clear saved settings. Charging disabled.");
        return;
    }
    Serial.println("[RESET] Wi-Fi and device pairing credentials erased. Restarting.");
    Serial.flush();
    delay(100);
    ESP.restart();
}

void readSerialCommands() {
    static char command[16];
    static size_t length = 0;
    static bool overflow = false;
    static uint32_t lastByte = 0;

    auto dispatch = [&]() {
        if (length == 0 && !overflow) return;
        command[length] = '\0';
        if (!overflow && strcmp(command, "red") == 0) {
            cutoffLatched.store(true);
            leaseUntil.store(0);
            serialAlarm.store(Alarm::Red);
            Serial.println("[ALARM] Red latched. Charging output off.");
        } else if (!overflow && strcmp(command, "yellow") == 0) {
            serialAlarm.store(Alarm::Yellow);
        } else if (!overflow && strcmp(command, "green") == 0) {
            serialAlarm.store(Alarm::Green);
        } else if (!overflow && strcmp(command, "auto") == 0) {
            serialAlarm.store(Alarm::Auto);
        } else if (!overflow && strcmp(command, "reset saved") == 0) {
            resetSavedSettings();
        } else {
            Serial.println("[SERIAL] Commands: green, yellow, red, auto, reset saved.");
        }
        length = 0;
        overflow = false;
    };

    while (Serial.available()) {
        const char byte = static_cast<char>(Serial.read());
        lastByte = millis();
        if (byte == '\r' || byte == '\n') dispatch();
        else if (length < sizeof(command) - 1) command[length++] = tolower(static_cast<unsigned char>(byte));
        else overflow = true;
    }
    if (millis() - lastByte >= 100) dispatch();
}

void notifyStatus(const char* status) {
    if (chStatus) {
        chStatus->setValue(status);
        chStatus->notify();
    }
    Serial.printf("[BLE] %s\n", status);
}

bool validKey(const char* key) {
    if (strlen(key) != 64) return false;
    for (size_t i = 0; i < 64; ++i) {
        if (!isxdigit(static_cast<unsigned char>(key[i]))) return false;
    }
    return true;
}

class ServerCallbacks : public NimBLEServerCallbacks {
    void onConnect(NimBLEServer*, NimBLEConnInfo&) override {
        if (chWifi) chWifi->setValue("[]");
        rescanRequested.store(true);
    }

    void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
        restartAdvertising.store(true);
    }
};

class WifiCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic*, NimBLEConnInfo&) override { rescanRequested.store(true); }
};

class CredentialsCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* characteristic, NimBLEConnInfo&) override {
        if (!credentialQueue || !acceptCredentials.load()) return;
        const std::string value = characteristic->getValue();
        JsonDocument doc;
        if (deserializeJson(doc, value.data(), value.size())) return;
        const char* ssid = doc["ssid"] | "";
        const char* password = doc["password"] | "";
        const char* key = doc["device_key"] | "";
        Credentials message{};
        if (!*ssid || strlen(ssid) >= sizeof(message.ssid) ||
            strlen(password) >= sizeof(message.password) || !validKey(key)) return;
        strlcpy(message.ssid, ssid, sizeof(message.ssid));
        strlcpy(message.password, password, sizeof(message.password));
        strlcpy(message.key, key, sizeof(message.key));
        xQueueOverwrite(credentialQueue, &message);
    }
};

void startBle() {
    if (bleRunning || !credentialQueue) return;
    provisioning.store(true);
    leaseUntil.store(0);
    newControlSession();
    NimBLEDevice::init(deviceName.c_str());
    NimBLEDevice::setMTU(517);
    auto* server = NimBLEDevice::createServer();
    server->setCallbacks(new ServerCallbacks());
    auto* service = server->createService(SERVICE_UUID);
    chWifi = service->createCharacteristic(WIFI_LIST_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
    chWifi->setCallbacks(new WifiCallbacks());
    chWifi->setValue("[]");
    auto* creds = service->createCharacteristic(CREDS_UUID, NIMBLE_PROPERTY::WRITE);
    creds->setCallbacks(new CredentialsCallbacks());
    chStatus = service->createCharacteristic(STATUS_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
    chStatus->setValue("idle");
    service->start();
    auto* advertising = NimBLEDevice::getAdvertising();
    advertising->setName(deviceName.c_str());
    NimBLEAdvertisementData scanResponse;
    scanResponse.setCompleteServices(NimBLEUUID(SERVICE_UUID));
    advertising->setScanResponseData(scanResponse);
    advertising->enableScanResponse(true);
    Serial.printf("[BLE] %s: %s\n", advertising->start() ? "Advertising" : "Advertising failed", deviceName.c_str());
    acceptCredentials.store(true);
    rescanRequested.store(true);
    bleRunning = true;
}

void stopBle() {
    if (!bleRunning) return;
    acceptCredentials.store(false);
    NimBLEDevice::deinit(true);
    chWifi = chStatus = nullptr;
    bleRunning = false;
    restartAdvertising.store(false);
    rescanRequested.store(false);
    xQueueReset(credentialQueue);
    provisioning.store(wifiSsid.isEmpty());
}

void processWifiScan() {
    if (wifiScanning) {
        const int count = WiFi.scanComplete();
        if (count == WIFI_SCAN_RUNNING) return;
        wifiScanning = false;
        JsonDocument doc;
        JsonArray networks = doc.to<JsonArray>();
        for (int i = 0; i < count && networks.size() < 8; ++i) {
            const String ssid = WiFi.SSID(i);
            if (ssid.isEmpty()) continue;
            bool duplicate = false;
            for (JsonObject item : networks) {
                if (ssid == item["ssid"].as<String>()) duplicate = true;
            }
            if (duplicate) continue;
            JsonObject item = networks.add<JsonObject>();
            item["ssid"] = ssid;
            item["rssi"] = WiFi.RSSI(i);
        }
        String output;
        serializeJson(doc, output);
        if (chWifi) {
            chWifi->setValue(output.c_str());
            chWifi->notify();
        }
        WiFi.scanDelete();
        return;
    }
    if (!rescanRequested.exchange(false)) return;
    WiFi.scanDelete();
    const int result = WiFi.scanNetworks(true, false);
    wifiScanning = result == WIFI_SCAN_RUNNING || result >= 0;
}

void beginWifi(const char* ssid, const char* password) {
    WiFi.disconnect(false, false);
    WiFi.begin(ssid, password);
}

void processProvisioning(uint32_t now) {
    if (!bleRunning) return;
    if (restartAdvertising.exchange(false)) NimBLEDevice::startAdvertising();
    if (joiningWifi) {
        if (WiFi.status() == WL_CONNECTED && WiFi.SSID() == candidate.ssid) {
            wifiSsid = candidate.ssid;
            wifiPassword = candidate.password;
            deviceKey = candidate.key;
            prefs.putString("ssid", wifiSsid);
            prefs.putString("pass", wifiPassword);
            prefs.putString("key", deviceKey);
            joiningWifi = false;
            acceptCredentials.store(false);
            xQueueReset(credentialQueue);
            provisioning.store(false);
            WiFi.setAutoReconnect(true);
            notifyStatus("connected");
            bleDeadline = millis() + 15000;
            nextSample = millis();
            nextControlPoll = millis();
        } else if (due(now, wifiDeadline)) {
            joiningWifi = false;
            if (!wifiSsid.isEmpty() && bleDeadline) {
                beginWifi(wifiSsid.c_str(), wifiPassword.c_str());
            } else {
                WiFi.disconnect(false, false);
            }
            rescanRequested.store(true);
            notifyStatus("failed");
        }
        return;
    }
    if (bleDeadline && due(now, bleDeadline)) {
        bleDeadline = 0;
        Serial.println("[BLE] Closing Bluetooth setup.");
        stopBle();
        return;
    }
    if (xQueueReceive(credentialQueue, &candidate, 0) == pdTRUE) {
        provisioning.store(true);
        leaseUntil.store(0);
        newControlSession();
        WiFi.scanDelete();
        wifiScanning = false;
        notifyStatus("connecting");
        beginWifi(candidate.ssid, candidate.password);
        joiningWifi = true;
        wifiDeadline = millis() + 20000;
        return;
    }
    if (provisioning.load()) processWifiScan();
}

int readMq135() {
    long sum = 0;
    for (int i = 0; i < 16; ++i) {
        sum += analogRead(PIN_MQ135);
        delay(2);
    }
    return static_cast<int>(sum / 16);
}

int level(float value, float yellow, float red) {
    return value > red ? 2 : (value > yellow ? 1 : 0);
}

void sampleNow() {
    const float ambient = mlxPresent ? mlx.readAmbientTempC() : NAN;
    const float battery = mlxPresent ? mlx.readObjectTempC() : NAN;
    const bool ambientValid = isfinite(ambient) && ambient >= -40 && ambient <= 120;
    const bool batteryValid = isfinite(battery) && battery >= -40 && battery <= 300;
    const time_t timestamp = time(nullptr);
    Reading reading{
        timestamp > 1700000000 ? static_cast<uint32_t>(timestamp) : 0U,
        ambientValid ? roundf(ambient * 10) / 10 : NAN,
        batteryValid ? roundf(battery * 10) / 10 : NAN,
        readMq135(), lastTvoc, 1
    };
    const uint32_t sampledAt = millis();
    portENTER_CRITICAL(&diagnosticsLock);
    sensorSnapshot = reading;
    sensorSnapshotAvailable = reading.t != 0;
    snapshotHasTvoc = sgpHealthy;
    sampleCollected = true;
    sensorSampleAt = sampledAt;
    portEXIT_CRITICAL(&diagnosticsLock);
    const SensorText values = sensorText(reading, snapshotHasTvoc);
    Serial.printf("[SENSORS] ambient_c=%s object_c=%s mq135_raw=%s tvoc_ppb=%s\n",
        values.ambient, values.object, values.mq, values.tvoc);
    if (ambientValid) Serial.printf(">ambient_c:%.1f\n", reading.rTemp);
    if (batteryValid) Serial.printf(">battery_c:%.1f\n", reading.temp);
    Serial.printf(">mq135_raw:%d\n", reading.mq135);
    if (snapshotHasTvoc) Serial.printf(">tvoc_ppb:%d\n", reading.tvocs);

    if (!ambientValid || !batteryValid) {
        sensorStatus.store(0);
        if (!mlxPresent) Serial.println("[READ] Skipped: MLX90614 initialization failed.");
        else Serial.println("[READ] Skipped: MLX90614 temperature invalid.");
        return;
    }

    const int batteryLevel = level(reading.temp, 40, 50);
    const int roomLevel = level(reading.rTemp, 40, 50);
    const int gasLevel = reading.mq135 > 1000 ? 2 : (reading.mq135 >= 750 ? 1 : 0);
    const int tvocLevel = level(reading.tvocs, 1500, 3000);
    if (batteryLevel == 2 || (gasLevel == 2 && tvocLevel == 2)) {
        reading.status = 3;
        cutoffLatched.store(true);
    } else if (max(max(batteryLevel, roomLevel), max(gasLevel, tvocLevel)) >= 1) {
        reading.status = 2;
    }

    if (reading.status == 1 && sgpHealthy) lastSafeSample.store(millis());
    sensorStatus.store(!sgpHealthy && reading.status < 3 ? 0 : reading.status);
    if (!snapshotHasTvoc) {
        Serial.println(sgpWarmingUp ? "[READ] Skipped: SGP30 warming up."
            : "[READ] Skipped: SGP30 TVOC unavailable.");
        return;
    }
    if (readingCount == BUFFER_CAPACITY) {
        memmove(readings, readings + 1, sizeof(Reading) * (BUFFER_CAPACITY - 1));
        --readingCount;
    }
    readings[readingCount++] = reading;
}

bool postJson(const char* url, const String& body, String* response = nullptr) {
    const char* request = response ? "heartbeat" : "telemetry";
    HttpResult& lastResult = response ? lastHeartbeat : lastTelemetry;
    const auto record = [&](const char* outcome, int code) {
        portENTER_CRITICAL(&diagnosticsLock);
        lastResult = {outcome, code};
        portEXIT_CRITICAL(&diagnosticsLock);
    };

    const char* unavailable = nullptr;
    if (!ROOT_CA[0]) unavailable = "missing_ca";
    else if (time(nullptr) <= 1700000000) unavailable = "clock_unsynced";
    else if (WiFi.status() != WL_CONNECTED) unavailable = "wifi_offline";
    if (unavailable) {
        record(unavailable, 0);
        Serial.printf("[HTTP] %s skipped: %s\n", request, unavailable);
        return false;
    }

    WiFiClientSecure client;
    client.setCACert(ROOT_CA);
    client.setHandshakeTimeout(3);
    HTTPClient http;
    http.setConnectTimeout(2000);
    http.setTimeout(2000);
    if (!http.begin(client, url)) {
        record("setup_failed", 0);
        Serial.printf("[HTTP] %s failed: client setup\n", request);
        return false;
    }
    http.addHeader("Content-Type", "application/json");
    http.addHeader("X-Device-Id", deviceName);
    http.addHeader("X-API-Key", deviceKey);
    const int status = http.POST(body);
    const bool success = status >= 200 && status < 300;
    record(success ? "ok" : (status > 0 ? "http_error" : "transport_error"), status);
    if (success) {
        pendingLedPulses.fetch_add(1);
        Serial.printf("[HTTP] %s accepted: HTTP %d\n", request, status);
        if (response) *response = http.getString();
    } else {
        // Response bodies and request headers can contain sensitive data.
        Serial.printf("[HTTP] %s failed: %s code=%d\n",
            request, status > 0 ? "HTTP" : "transport", status);
    }
    http.end();
    return success;
}

void pollCharging() {
    if (newSessionRequired.load()) newControlSession();
    const uint32_t started = millis();
    JsonDocument report;
    report["session"] = controlSession;
    const bool relayOn = chargeOutputOn.load();
    const bool relayChanged = lastReportedRelay != static_cast<int>(relayOn);
    const bool includeRelay = !relayChangeOnlySupported || relayChanged;
    if (includeRelay) report["on"] = relayOn;
    report["ready"] = controlTaskRunning && canCharge(started);
    if (sensorSnapshotAvailable) {
        JsonObject sensors = report["sensors"].to<JsonObject>();
        sensors["t"] = sensorSnapshot.t;
        if (isfinite(sensorSnapshot.rTemp)) sensors["r_temp"] = sensorSnapshot.rTemp;
        if (isfinite(sensorSnapshot.temp)) sensors["temp"] = sensorSnapshot.temp;
        sensors["mq135"] = sensorSnapshot.mq135;
        if (snapshotHasTvoc) sensors["tvocs"] = sensorSnapshot.tvocs;
    }
    String body, response;
    serializeJson(report, body);
    if (!postJson(CONTROL_URL, body, &response)) {
        // A rollback or missing server baseline requires a full report next time.
        if (!includeRelay && (lastHeartbeat.code == 400 || lastHeartbeat.code == 409)) {
            relayChangeOnlySupported = false;
        }
        return;
    }

    JsonDocument command;
    if (deserializeJson(command, response) || !command["leaseMs"].is<uint32_t>()) {
        Serial.println("[HTTP] heartbeat response missing a valid lease.");
        return;
    }
    relayChangeOnlySupported = command["relayChangeOnly"] == true;
    if (includeRelay) {
        lastReportedRelay = relayOn;
        if (relayChanged) Serial.printf("[RELAY] Output command reported: %s\n", relayOn ? "ON" : "OFF");
    }
    const uint32_t duration = command["leaseMs"].as<uint32_t>();
    if (duration == 0) {
        leaseUntil.store(0);
    } else if (duration <= MAX_LEASE_MS && millis() - started < duration && canCharge(millis())) {
        // Include request transit time so a delayed response cannot extend the lease.
        leaseUntil.store(started + duration);
    }
}

void uploadReadings() {
    if (!readingCount) return;
    JsonDocument doc;
    JsonArray batch = doc.to<JsonArray>();
    for (int i = 0; i < readingCount; ++i) {
        const Reading& reading = readings[i];
        JsonObject item = batch.add<JsonObject>();
        if (reading.t) item["t"] = reading.t;
        item["r_temp"] = reading.rTemp;
        item["temp"] = reading.temp;
        item["mq135"] = reading.mq135;
        item["tvocs"] = reading.tvocs;
        item["status"] = reading.status;
    }
    String body;
    serializeJson(doc, body);
    if (postJson(INGEST_URL, body)) readingCount = 0;
}

void checkSetupButton(uint32_t now) {
    static bool pressed = false;
    static bool resetAttempted = false;
    static uint32_t pressedAt = 0;
    if (digitalRead(PIN_RESET_BTN) == LOW) {
        if (!pressed) {
            pressed = true;
            resetAttempted = false;
            pressedAt = now;
        } else if (!resetAttempted && now - pressedAt >= 3000) {
            resetAttempted = true;
            resetSavedSettings();
        }
    } else if (pressed) {
        pressed = false;
        if (!resetAttempted && now - pressedAt >= 50 && !wifiSsid.isEmpty()) {
            const bool waitingForCredentials = bleRunning && bleDeadline == 0;
            if (!waitingForCredentials) {
                startBle();
                if (bleRunning) {
                    bleDeadline = millis() + PROVISION_WINDOW_MS;
                    Serial.println("[BLE] Setup window open for five minutes.");
                }
            }
        }
    }
}

void setup() {
    outputsValid = validOutputs();
    if (outputsValid) {
        initOutput(EVWATCH_RELAY_PIN, RELAY_OFF);
        if (EVWATCH_RELAY_PIN >= 0) {
            relayReadbackEnabled = gpio_input_enable(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN)) == ESP_OK;
        }
        initOutput(EVWATCH_BUZZER_PIN, LOW);
        initOutput(EVWATCH_GREEN_PIN, LOW);
        initOutput(EVWATCH_YELLOW_PIN, LOW);
        initOutput(EVWATCH_RED_PIN, LOW);
        controlTaskRunning = xTaskCreate(chargingTask, "charge-output", 3072, nullptr, 3, nullptr) == pdPASS;
    }
    Serial.begin(115200);
    Serial.printf("\n[BOOT] EVWatch, reset reason=%d, relay GPIO=%d (active-low)\n",
        static_cast<int>(esp_reset_reason()), EVWATCH_RELAY_PIN);
    Serial.println("[SERIAL] Commands: green, yellow, red, auto, reset saved.");
    if (!outputsValid || !controlTaskRunning) Serial.println("[CHARGE] Output controller disabled.");
    if (!ROOT_CA[0]) Serial.println("[HTTPS] Configure EVWATCH_ROOT_CA to enable uploads and control.");

    uint64_t mac = ESP.getEfuseMac();
    char name[24];
    snprintf(name, sizeof(name), "EVWatch-%02X%02X%02X",
        static_cast<uint8_t>(mac >> 24), static_cast<uint8_t>(mac >> 32), static_cast<uint8_t>(mac >> 40));
    deviceName = name;
    newControlSession();
    credentialQueue = xQueueCreate(1, sizeof(Credentials));
    pinMode(PIN_RESET_BTN, INPUT_PULLUP);
    Serial.printf("[I2C] Starting SDA=%d SCL=%d\n", PIN_SDA, PIN_SCL);
    if (Wire.begin(PIN_SDA, PIN_SCL)) {
        Wire.setTimeOut(50);
        Serial.println("[I2C] Initializing MLX90614...");
        mlxPresent = mlx.begin();
        Serial.printf("[I2C] MLX90614 %s\n", mlxPresent ? "OK" : "FAILED");
        Serial.println("[I2C] Initializing SGP30...");
        sgpPresent = sgp.begin();
        if (sgpPresent) {
            sgpInitializedAt = millis();
            lastIaq = sgpInitializedAt;
            sgpWarmingUp = true;
            Serial.println("[I2C] SGP30 warming up. TVOC unavailable until the 16-second mark.");
        }
        Serial.printf("[I2C] SGP30 %s\n", sgpPresent ? "OK" : "FAILED");
    } else {
        Serial.println("[I2C] Wire.begin failed.");
    }
    analogReadResolution(12);

    const bool storageReady = prefs.begin("evwatch", false);
    if (!storageReady) Serial.println("[NVS] Could not open saved settings.");
    const bool wifiResetDone = storageReady && prefs.getBool("wifi_reset_v1", false);
    if (wifiResetDone) {
        wifiSsid = prefs.getString("ssid", "");
        wifiPassword = prefs.getString("pass", "");
        deviceKey = prefs.getString("key", "");
    } else if (storageReady) {
        const bool clearedSsid = !prefs.isKey("ssid") || prefs.remove("ssid");
        const bool clearedPassword = !prefs.isKey("pass") || prefs.remove("pass");
        if (clearedSsid && clearedPassword && prefs.putBool("wifi_reset_v1", true)) {
            Serial.println("[WIFI] Old Wi-Fi settings cleared. Reconnect through Bluetooth.");
        } else {
            Serial.println("[NVS] Could not finish Wi-Fi reset. Starting without saved Wi-Fi.");
        }
    }
    // EVWatch stores Wi-Fi credentials in Preferences after BLE provisioning succeeds.
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    if (!wifiSsid.isEmpty() && validKey(deviceKey.c_str())) {
        Serial.println("[WIFI] Connecting with saved settings (20-second timeout).");
        WiFi.setAutoReconnect(true);
        beginWifi(wifiSsid.c_str(), wifiPassword.c_str());
        wifiOfflineSince = millis();
        provisioning.store(false);
    } else {
        wifiSsid = "";
        WiFi.setAutoReconnect(false);
        Serial.println("[WIFI] No usable saved settings. Bluetooth will wait for credentials.");
        startBle();
    }
    nextSample = millis();
    nextControlPoll = millis();
    nextTelemetryUpload = millis();
    if (xTaskCreate(diagnosticsTask, "diagnostics", 4096, nullptr, 1, nullptr) != pdPASS) {
        Serial.println("[STATUS] Could not start the diagnostics task.");
    }
}

void serviceClockSync(uint32_t now) {
    static bool wasConnected = false;
    static bool syncReported = false;
    static uint32_t nextAttempt = 0;

    if (WiFi.status() != WL_CONNECTED) {
        wasConnected = false;
        return;
    }

    const bool clockReady = time(nullptr) > 1700000000;
    if (!wasConnected || (!clockReady && due(now, nextAttempt))) {
        Serial.println(wasConnected ? "[CLOCK] Still waiting; retrying NTP." : "[CLOCK] Starting NTP after Wi-Fi connected.");
        configTime(0, 0, "pool.ntp.org", "time.google.com");
        nextAttempt = now + 30000;
    }
    wasConnected = true;
    if (clockReady && !syncReported) {
        syncReported = true;
        Serial.println("[CLOCK] Synced. HTTPS requests enabled.");
    }
}

void loop() {
    uint32_t now = millis();
    checkSetupButton(now);
    readSerialCommands();
    processProvisioning(now);
    serviceClockSync(millis());

    now = millis();
    if (sgpPresent && now - lastIaq >= SGP30_MEASUREMENT_INTERVAL_MS) {
        lastIaq = now;
        // Keep the IAQ measurement cadence during warm-up and discard its dummy readings.
        const bool measured = sgp.IAQmeasure();
        if (sgpWarmingUp && measured && now - sgpInitializedAt >= SGP30_FIRST_LIVE_MEASUREMENT_MS) {
            sgpWarmingUp = false;
            Serial.println("[SGP30] Warm-up complete.");
        }
        sgpHealthy = measured && !sgpWarmingUp;
        if (sgpHealthy) lastTvoc = sgp.TVOC;
        else if (sensorStatus.load() != 3) sensorStatus.store(0);
    }

    const bool sampleDue = due(now, nextSample);
    if (sampleDue) {
        nextSample = now + SAMPLE_MS;
        sampleNow();
    }

    if (!provisioning.load() && !joiningWifi && !wifiSsid.isEmpty()) {
        if (WiFi.status() == WL_CONNECTED) {
            wifiOfflineSince = now;
            if (due(millis(), nextControlPoll)) {
                nextControlPoll = millis() + CONTROL_POLL_MS;
                pollCharging();
            }
            if (due(millis(), nextTelemetryUpload)) {
                nextTelemetryUpload = millis() + TELEMETRY_UPLOAD_MS;
                uploadReadings();
            }
        } else if (!bleRunning && now - wifiOfflineSince >= WIFI_RECOVERY_MS) {
            Serial.println("[WIFI] Offline for 20 seconds. Bluetooth will wait for credentials.");
            WiFi.setAutoReconnect(false);
            WiFi.disconnect(false, false);
            bleDeadline = 0;
            startBle();
        }
    }

    delay(20);
}
