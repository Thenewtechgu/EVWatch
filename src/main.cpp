#include <Arduino.h>
#include "RelayFeedback.h"
#include "TvocRise.h"
#include "CloudMaintenance.h"
#include <HWCDC.h>
HWCDC usbSerial;
#include "WifiConsole.h"
#include <ArduinoOTA.h>
#include <ESPmDNS.h>

#if __has_include("EvWatchMaintenanceSecret.h")
#include "EvWatchMaintenanceSecret.h"
#else
#define EVWATCH_MAINTENANCE_PASSWORD ""
#endif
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
#include <esp_heap_caps.h>
#include <esp_wifi.h>
#include <esp_mac.h>
#include <mbedtls/platform.h>
#include <mbedtls/sha256.h>
#include <mbedtls/md.h>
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

#ifndef EVWATCH_RELAY_FEEDBACK_CLOSED_PIN
#define EVWATCH_RELAY_FEEDBACK_CLOSED_PIN -1
#endif
#ifndef EVWATCH_RELAY_FEEDBACK_OPEN_PIN
#define EVWATCH_RELAY_FEEDBACK_OPEN_PIN -1
#endif
#ifndef EVWATCH_RELAY_LEGACY_PIN
#define EVWATCH_RELAY_LEGACY_PIN -1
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
static const char DEVICE_NAME_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26ab";
static const char TELEMETRY_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26ad";
static const char PROFILES_UUID[] = "beb5483e-36e1-4688-b7f5-ea07361b26ac";
static const char ROOT_CA[] = EVWATCH_ROOT_CA;
constexpr uint32_t SAMPLE_MS = 1000, CONTROL_POLL_MS = 1000, TELEMETRY_UPLOAD_MS = 1000;
constexpr uint32_t MAX_LEASE_MS = 15000, WIFI_RECOVERY_MS = 20000;
constexpr uint32_t SENSOR_MAX_AGE_MS = 15000, PROVISION_WINDOW_MS = 5 * 60 * 1000;
constexpr uint32_t STATUS_INTERVAL_MS = 5000, LED_PULSE_MS = 120, LED_GAP_MS = 80;
constexpr int BUFFER_CAPACITY = 30;
#ifndef EVWATCH_RELAY_ACTIVE_HIGH
#define EVWATCH_RELAY_ACTIVE_HIGH 0
#endif
// Relay pin levels, derived from the one polarity setting in EvWatchConfig.h. Every relay write,
// readback and comparison uses these; never write HIGH/LOW for the relay directly.
constexpr int RELAY_ON = EVWATCH_RELAY_ACTIVE_HIGH ? HIGH : LOW;
constexpr int RELAY_OFF = EVWATCH_RELAY_ACTIVE_HIGH ? LOW : HIGH;
constexpr const char* levelName(int level) { return level == HIGH ? "HIGH" : "LOW"; }

struct Reading { uint32_t t; float rTemp, temp; int mq135, tvocs, status; };
struct Credentials {
    char ssid[33];
    char password[65];
    char key[65];
    char ticket[65];
};
constexpr uint8_t MAX_WIFI_PROFILES = 4;
struct WifiProfile { char ssid[33]; char password[65]; };
struct WifiProfiles {
    char key[65];
    uint8_t count;
    WifiProfile entries[MAX_WIFI_PROFILES];
};
WifiProfiles profiles{};
uint8_t wifiProfileIndex = 0, wifiProfilesTried = 0;
uint32_t bleSequence = 0, bleSequenceLimit = 0;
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
NimBLECharacteristic *chTelemetry = nullptr, *chProfiles = nullptr;
std::atomic<bool> telemetrySubscribed{false};

String deviceName, wifiSsid, wifiPassword, deviceKey;
char controlSession[33];
// RELAY_ASSUMED: no feedback wiring, so the contact bits repeat the commanded state.
constexpr uint8_t RELAY_CONTACT_MASK = 0x03, RELAY_COMMANDED_ON = 0x04, RELAY_FAULT = 0x08, RELAY_ASSUMED = 0x10;
std::atomic<uint8_t> relayState{0};
uint8_t lastHeartbeatRelayState = UINT8_MAX;
bool relayFeedbackConfigured = false;
Reading readings[BUFFER_CAPACITY];
// sensorTask appends readings while loop() uploads them.
portMUX_TYPE readingsLock = portMUX_INITIALIZER_UNLOCKED;
Reading sensorSnapshot{};
bool sensorSnapshotAvailable = false, snapshotHasTvoc = false;
bool sampleCollected = false;
uint32_t sensorSampleAt = 0;
HttpResult lastHeartbeat, lastTelemetry;
// Share only short copies with the diagnostics task.
portMUX_TYPE diagnosticsLock = portMUX_INITIALIZER_UNLOCKED;
std::atomic<uint32_t> pendingLedPulses{0};
int readingCount = 0, lastTvoc = 0;
std::atomic<bool> mlxPresent{false};
bool i2cReady = false, sgpPresent = false, sgpHealthy = false;
TvocRise tvocRise;
bool rapidTvocAlert = false;
uint32_t nextMlxRetry = 0;
constexpr uint32_t MLX_RETRY_MS = 10000;
bool sgpWarmingUp = false;
uint32_t sgpInitializedAt = 0;
std::atomic<bool> bleRunning{false};
bool wifiScanning = false, joiningWifi = false;
bool outputsValid = false, controlTaskRunning = false, relayReadbackEnabled = false;
bool automaticSetup = false, hadWifiConnection = false;
bool directHeartbeatSeen = false;
std::atomic<bool> bluetoothFallback{false};
uint32_t lastDirectHeartbeat = 0;
uint32_t bleDeadline = 0, wifiDeadline = 0, nextSample = 0;
uint32_t nextControlPoll = 0, nextTelemetryUpload = 0, lastIaq = 0, wifiOfflineSince = 0;
Credentials candidate{};
std::atomic<bool> rescanRequested{false}, restartAdvertising{false};
std::atomic<bool> scanResultReady{false};
std::atomic<uint32_t> wifiIpGeneration{0};
std::atomic<int> wifiDisconnectReason{-1};
std::atomic<bool> wifiAssociated{false};
// Kept for the whole join attempt so setup can tell the app why it failed.
std::atomic<int> joinFailureReason{0};
std::atomic<uint8_t> joinFailureCount{0};
std::atomic<bool> joinAssociated{false};
uint32_t joinIpBaseline = 0;
// Set only by a physical BOOT press: someone holding the board may re-pair it to the app.
uint32_t physicalSetupUntil = 0;
bool joinRetried = false;
bool provisioningHeartbeatPending = false;

std::atomic<uint32_t> leaseUntil{0}, lastSafeSample{0};
std::atomic<bool> localStop{false}, renewControlSession{false};
// Local charging control: the relay follows the owner's last On/Off (saved across reboots)
// whenever the sensors allow it, with or without Wi-Fi. The server only relays commands.
std::atomic<bool> userWantsOn{true}, chargeSettingDirty{false};
std::atomic<uint32_t> appliedCommand{0};
// Which rule latched red (shown in [SENS], Teleplot and the one-time [ALARM] line).
std::atomic<const char*> redReason{"none"};
// Startup check: -1 normal, 0 force the relay off, 1 pulse it on (only when safe).
std::atomic<int8_t> relayTest{-1};
std::atomic<bool> indicatorTest{false};
std::atomic<bool> selfTestDone{false};
char selfTestResult[96] = "pending";
std::atomic<int> sensorStatus{0};
std::atomic<bool> cutoffLatched{false}, provisioning{true};
std::atomic<bool> acceptCredentials{false};
std::atomic<Alarm> serialAlarm{Alarm::Auto};
// BOOT button, read by the diagnostics task so blocking network calls can't hide a press.
std::atomic<bool> setupButtonReleased{false}, setupButtonHeld{false};
// Bluetooth setup window (BOOT press or no saved Wi-Fi); shown blue, ahead of fallback pink.
std::atomic<bool> setupWindowOpen{false};
WifiConsole console;
CloudMaintenance cloud(console, console.cloudLogs);
void latchRed(const char* reason) {
    if (!cutoffLatched.exchange(true)) {
        redReason.store(reason);
        console.printf("[ALARM] RED latched: %s. Relay forced off until On (app) or `green` once safe.\n", reason);
    }
}
std::atomic<bool> maintenanceActive{false};
constexpr char maintenancePassword[] = EVWATCH_MAINTENANCE_PASSWORD;
std::atomic<uint32_t> serialYellowStartedAt{0};

bool due(uint32_t now, uint32_t deadline) {
    return static_cast<int32_t>(now - deadline) >= 0;
}

void newControlSession() {
    leaseUntil.store(0);
    lastHeartbeatRelayState = UINT8_MAX;
    renewControlSession.store(false);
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
    if (EVWATCH_RELAY_LEGACY_PIN >= 0) {
        if (!GPIO_IS_VALID_OUTPUT_GPIO(EVWATCH_RELAY_LEGACY_PIN) ||
            EVWATCH_RELAY_LEGACY_PIN == PIN_SDA || EVWATCH_RELAY_LEGACY_PIN == PIN_SCL ||
            EVWATCH_RELAY_LEGACY_PIN == PIN_MQ135 || EVWATCH_RELAY_LEGACY_PIN == PIN_RESET_BTN ||
            EVWATCH_RELAY_LEGACY_PIN == PIN_LED || EVWATCH_RELAY_LEGACY_PIN == EVWATCH_RELAY_PIN) {
            return false;
        }
        for (size_t i = 1; i < sizeof(pins) / sizeof(pins[0]); ++i) {
            if (EVWATCH_RELAY_LEGACY_PIN == pins[i]) return false;
        }
    }
    return true;
}

bool initRelayFeedback() {
    const int closed = EVWATCH_RELAY_FEEDBACK_CLOSED_PIN;
    const int open = EVWATCH_RELAY_FEEDBACK_OPEN_PIN;
    const int reserved[] = {PIN_SDA, PIN_SCL, PIN_MQ135, PIN_RESET_BTN, PIN_LED,
        EVWATCH_RELAY_PIN, EVWATCH_BUZZER_PIN, EVWATCH_GREEN_PIN, EVWATCH_YELLOW_PIN, EVWATCH_RED_PIN};
    if (!GPIO_IS_VALID_GPIO(closed) || !GPIO_IS_VALID_GPIO(open) || closed == open) return false;
    for (int pin : reserved) {
        if (closed == pin || open == pin) return false;
    }
    pinMode(closed, INPUT_PULLUP);
    pinMode(open, INPUT_PULLUP);
    return true;
}

RelayContact confirmedContact(uint8_t state) {
    return static_cast<RelayContact>(state & RELAY_CONTACT_MASK);
}

void initOutput(int pin, int offLevel) {
    if (pin < 0) return;
    // Set the inactive latch before enabling output.
    gpio_hold_dis(static_cast<gpio_num_t>(pin));
    gpio_set_level(static_cast<gpio_num_t>(pin), offLevel);
    gpio_set_direction(static_cast<gpio_num_t>(pin), GPIO_MODE_OUTPUT);
}

void holdRelayOff(int pin) {
    if (pin < 0) return;
    // A held latch survives a reset on some ESP32-S3 power paths. Release it
    // before writing HIGH or an old LOW can keep the relay energized forever.
    gpio_hold_dis(static_cast<gpio_num_t>(pin));
    gpio_set_level(static_cast<gpio_num_t>(pin), RELAY_OFF);
    gpio_set_direction(static_cast<gpio_num_t>(pin), GPIO_MODE_OUTPUT);
    gpio_hold_en(static_cast<gpio_num_t>(pin));
}

void setOutput(int pin, int level) {
    if (pin >= 0) {
        gpio_hold_dis(static_cast<gpio_num_t>(pin));
        gpio_set_level(static_cast<gpio_num_t>(pin), level);
    }
}

// Relay drive mode. Push-pull drives 3.3 V for OFF; a 5 V relay module can still see that as
// "on" (its input LED needs ~5 V to go dark). Open-drain releases the pin for OFF so the
// module's own pull-up turns its input fully off. Saved in NVS ("relay_od"), Serial `relay drive`.
std::atomic<bool> relayOpenDrain{false};

void applyRelayDriveMode() {
    if (EVWATCH_RELAY_PIN < 0) return;
    // Open-drain can only pull LOW, so an active-high relay could never be turned on: push-pull only.
    if (EVWATCH_RELAY_ACTIVE_HIGH) relayOpenDrain.store(false);
    const gpio_num_t pin = static_cast<gpio_num_t>(EVWATCH_RELAY_PIN);
    gpio_hold_dis(pin);
    gpio_set_level(pin, RELAY_OFF);
    gpio_set_direction(pin, relayOpenDrain.load() ? GPIO_MODE_INPUT_OUTPUT_OD : GPIO_MODE_INPUT_OUTPUT);
    // A released open-drain pin would float with nothing connected; keep it defined.
    gpio_set_pull_mode(pin, relayOpenDrain.load() ? GPIO_PULLUP_ONLY : GPIO_FLOATING);
    relayReadbackEnabled = true;
}

int relayPinReadback() {
    return EVWATCH_RELAY_PIN >= 0 ? gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN)) : -1;
}

void setRelayOutput(bool on) {
    // GPIO13 is the current relay input. GPIO16 is kept as an explicitly
    // configured migration output because older installations used that pin.
    // Both inputs receive the same safe command, so a stale wire cannot defeat
    // an alarm cutoff. Remove the legacy pin from EvWatchConfig.h once rewired.
    setOutput(EVWATCH_RELAY_PIN, on ? RELAY_ON : RELAY_OFF);
    if (EVWATCH_RELAY_LEGACY_PIN >= 0) {
        // The legacy path is a cutoff-only path. It must never be energized by
        // a new ON lease while the installation is being rewired.
        setOutput(EVWATCH_RELAY_LEGACY_PIN, RELAY_OFF);
    }
    if (!on) {
        gpio_hold_en(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN));
        if (EVWATCH_RELAY_LEGACY_PIN >= 0) {
            gpio_hold_en(static_cast<gpio_num_t>(EVWATCH_RELAY_LEGACY_PIN));
        }
    }
}

bool relayOutputReadbackFault(bool commandedOn) {
    if (!relayReadbackEnabled) return false;
    const int expected = commandedOn ? RELAY_ON : RELAY_OFF;
    if (gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN)) != expected) return true;
    // GPIO16 is deliberately cutoff-only during migration.
    return EVWATCH_RELAY_LEGACY_PIN >= 0 &&
        gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_LEGACY_PIN)) != RELAY_OFF;
}

bool canCharge(uint32_t now) {
    const uint32_t sample = lastSafeSample.load();
    const Alarm alarm = serialAlarm.load();
    // Safe to power the charger: fresh valid temperatures, no red latch, no relay fault, no
    // firmware install. Yellow keeps it on. Wi-Fi and Bluetooth don't matter (local control).
    return outputsValid && EVWATCH_RELAY_PIN >= 0 &&
        !maintenanceActive.load() && !cloud.inhibitsCharging() &&
        !(relayState.load() & RELAY_FAULT) && !cutoffLatched.load() && sensorStatus.load() < 3 &&
        alarm != Alarm::Red && sample != 0 && now - sample < SENSOR_MAX_AGE_MS;
}

// Every reason the relay is held off right now (empty when it may be on). Mirrors canCharge().
String relayBlockers(uint32_t now) {
    String out;
    auto add = [&](const char* item) {
        if (out.length()) out += ",";
        out += item;
    };
    const uint32_t sample = lastSafeSample.load();
    if (!userWantsOn.load()) add("owner_off");
    if (!outputsValid || EVWATCH_RELAY_PIN < 0) add("relay_pin_invalid");
    if (maintenanceActive.load()) add("maintenance");
    if (cloud.inhibitsCharging()) add("firmware_install");
    if (relayState.load() & RELAY_FAULT) add("relay_fault");
    if (cutoffLatched.load()) add("red_cutoff_latched");
    if (sensorStatus.load() == 3) add("sensors_red");
    if (serialAlarm.load() == Alarm::Red) add("serial_red_test");
    if (sample == 0 && sensorStatus.load() != 3) add("no_valid_temperature");
    else if (sample != 0 && now - sample >= SENSOR_MAX_AGE_MS) add("readings_stale");
    return out;
}

// On/Off from the app, web or Serial. On also clears a red latch once the sensors are no longer red.
void requestCharging(bool on, const char* source) {
    userWantsOn.store(on);
    localStop.store(!on);
    chargeSettingDirty.store(true);
    if (on && cutoffLatched.load()) {
        if (sensorStatus.load() == 3) {
            console.printf("[CHARGE] On from %s: sensors still red, cutoff stays latched.\n", source);
            return;
        }
        cutoffLatched.store(false);
        redReason.store("none");
        if (serialAlarm.load() == Alarm::Red) serialAlarm.store(Alarm::Auto);
    }
    console.printf("[CHARGE] %s requested from %s.\n", on ? "On" : "Off", source);
}

bool readyForLease(uint32_t now, uint8_t state) {
    return controlTaskRunning && canCharge(now) &&
        ((state & RELAY_COMMANDED_ON) || confirmedContact(state) == RelayContact::Open);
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
    const char* legacyGpioLevel = "unused";
    if (EVWATCH_RELAY_LEGACY_PIN >= 0) {
        legacyGpioLevel = gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_LEGACY_PIN)) ? "HIGH" : "LOW";
    }
    const uint8_t state = relayState.load();
    const RelayContact contact = confirmedContact(state);
    const char* contactLabel = contact == RelayContact::Closed ? "closed" :
        (contact == RelayContact::Open ? "open" : "unknown");
    const wl_status_t wifi = WiFi.status();
    console.printf("[STATUS] wifi=%s(%d) clock=%s ble=%d provisioning=%d ready=%d "
        "heartbeat=%s(%d) telemetry=%s(%d) lease_ms=%lu relay_cmd=%s relay_gpio=%d gpio_level=%s legacy_gpio=%d:%s "
        "contact=%s relay_fault=%d cutoff=%d sample_age_ms=%s ambient_c=%s object_c=%s mq135_raw=%s tvoc_ppb=%s\n",
        wifi == WL_CONNECTED ? "connected" : "offline", static_cast<int>(wifi),
        time(nullptr) > 1700000000 ? "synced" : "waiting", bleRunning.load(), provisioning.load(),
        readyForLease(now, state), heartbeat.outcome, heartbeat.code, telemetry.outcome, telemetry.code,
        static_cast<unsigned long>(leaseMs), (state & RELAY_COMMANDED_ON) ? "on" : "off",
        EVWATCH_RELAY_PIN, gpioLevel, EVWATCH_RELAY_LEGACY_PIN, legacyGpioLevel, contactLabel,
        (state & RELAY_FAULT) != 0, cutoffLatched.load(), age, values.ambient, values.object, values.mq, values.tvoc);
}

// Erases everything stored for this owner (Wi-Fi, pairing key, gas baseline) and restarts.
// The BLE sample counter stays: the server rejects sequence numbers that go backwards.
[[noreturn]] void factoryReset() {
    provisioning.store(true);
    leaseUntil.store(0);
    setRelayOutput(false);
    Preferences store;
    const bool cleared = store.begin("evwatch", false) && store.clear();
    store.end();
    esp_wifi_restore();
    console.println(cleared ? "[RESET] BOOT held: Wi-Fi, pairing and gas baseline erased. Restarting."
        : "[RESET] BOOT held: could not erase saved settings. Restarting.");
    Serial.flush();
    delay(200);
    ESP.restart();
    while (true) {}
}

void serviceSetupButton(uint32_t now) {
    static bool pressed = false;
    static uint32_t pressedAt = 0;
    if (digitalRead(PIN_RESET_BTN) == LOW) {
        if (!pressed) {
            pressed = true;
            pressedAt = now;
        }
        setupButtonHeld.store(now - pressedAt >= 1000);
        if (now - pressedAt >= 3000) factoryReset();
    } else if (pressed) {
        pressed = false;
        setupButtonHeld.store(false);
        if (now - pressedAt >= 50) setupButtonReleased.store(true);
    }
}

// One-line relay diagnostics: what is wanted, what blocks it, and the real pin level.
void printRelayDebug() {
    const uint32_t now = millis();
    const uint8_t state = relayState.load();
    const bool commandedOn = state & RELAY_COMMANDED_ON;
    const int read = relayPinReadback();
    const int expected = commandedOn ? RELAY_ON : RELAY_OFF;
    const String blockers = relayBlockers(now);
    console.printf("[RELAY-DBG] owner=%s safe=%s blockers=%s cmd=%s gpio%d expect=%s read=%s%s mode=%s "
        "sensor_status=%d cutoff=%d test=%d\n",
        userWantsOn.load() ? "on" : "off", canCharge(now) ? "yes" : "no",
        blockers.length() ? blockers.c_str() : "none", commandedOn ? "on" : "off", EVWATCH_RELAY_PIN,
        levelName(expected), read < 0 ? "n/a" : levelName(read),
        read >= 0 && read != expected ? " MISMATCH" : "",
        relayOpenDrain.load() ? "open-drain" : "push-pull", sensorStatus.load(), cutoffLatched.load(),
        relayTest.load());
}

void printRelayHelp() {
    console.printf("[RELAY-HELP] Relay input on GPIO%d, %s: %s = relay ON, %s = relay OFF.\n",
        EVWATCH_RELAY_PIN, EVWATCH_RELAY_ACTIVE_HIGH ? "active-high" : "active-low",
        levelName(RELAY_ON), levelName(RELAY_OFF));
    console.println("[RELAY-HELP] 1) Send `relay test`: watch the small LED on the relay module and measure IN to GND.");
    console.println("[RELAY-HELP]    Module LED never changes  -> IN is not wired to this GPIO (check pin label), or GND not shared.");
    console.println("[RELAY-HELP]    LED changes, no click     -> relay coil has no 5 V (check VCC/JD-VCC to 5V, and GND).");
    console.println("[RELAY-HELP]    LED stays (dim) on at OFF -> 5 V module can't see 3.3 V as OFF: send `relay drive od`,");
    console.println("[RELAY-HELP]                                 or remove JD-VCC jumper: VCC->3V3, JD-VCC->5V.");
    console.println("[RELAY-HELP]    IN reads ~0 V at OFF      -> short to GND or wrong pin.");
    console.println("[RELAY-HELP] 2) `relay drive od` / `relay drive pp` switch open-drain / push-pull (saved).");
}

void relayTestTask(void*) {
    console.println("[RELAY-TEST] Toggling the relay 5 times (1 s each). Watch the module LED and listen.");
    for (int i = 1; i <= 5; ++i) {
        relayTest.store(1);
        vTaskDelay(pdMS_TO_TICKS(1000));
        const int onRead = relayPinReadback();
        const bool drove = relayState.load() & RELAY_COMMANDED_ON;
        relayTest.store(0);
        vTaskDelay(pdMS_TO_TICKS(1000));
        const int offRead = relayPinReadback();
        console.printf("[RELAY-TEST] %d/5: ON step %s (pin read %s), OFF step pin read %s.\n", i,
            drove ? "driven" : "SKIPPED (not safe, see blockers)", onRead ? "HIGH" : "LOW", offRead ? "HIGH" : "LOW");
        if (!drove) {
            const String blockers = relayBlockers(millis());
            console.printf("[RELAY-TEST] ON blocked by: %s\n", blockers.c_str());
        }
    }
    relayTest.store(-1);
    console.println("[RELAY-TEST] Done. Relay back under normal control.");
    vTaskDelete(nullptr);
}

void diagnosticsTask(void*) {
    uint32_t nextStatus = millis() + STATUS_INTERVAL_MS;
    uint32_t ledDeadline = millis();
    bool pulsing = false;
    uint32_t lastColor = UINT32_MAX;

    while (true) {
        const uint32_t now = millis();
        serviceSetupButton(now);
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

        const bool cutoff = cutoffLatched.load() || (relayState.load() & RELAY_FAULT);
        uint32_t color = 0x180000;
        if (setupButtonHeld.load()) color = 0x404040;  // White: keep holding BOOT to reset.
        else if (pulsing) color = cutoff ? 0x600000 : 0x303030;
        // Setup open: blue; once Wi-Fi is up during setup, blue and green alternate.
        else if (!cutoff && setupWindowOpen.load()) {
            color = WiFi.status() == WL_CONNECTED && (now / 500) % 2 ? 0x001800 : 0x000030;
        }
        else if (!cutoff && bluetoothFallback.load() && bleRunning.load()) color = 0x30081c;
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
    bool hadSafetyAlert = false;
    RelayFeedback feedback(millis());
    while (true) {
        const uint32_t now = millis();
        const int status = sensorStatus.load();
        const Alarm alarmTest = serialAlarm.load();
        // Red (critical reading or Serial test) latches the cutoff until locally cleared or rebooted.
        if (status == 3 || alarmTest == Alarm::Red) latchRed(status == 3 ? "sensor status red" : "Serial red test");
        hadSafetyAlert = status >= 2;
        // Every OFF condition in canCharge() and the owner's Off win over ON.
        const bool wantsOn = userWantsOn.load() && canCharge(now);
        if (relayFeedbackConfigured) {
            const RelayContact raw = decodeRelayContact(
                digitalRead(EVWATCH_RELAY_FEEDBACK_CLOSED_PIN) == LOW,
                digitalRead(EVWATCH_RELAY_FEEDBACK_OPEN_PIN) == LOW);
            feedback.sample(raw, wasOn && wantsOn, now);
        }
        // Without feedback wiring the commanded state is the only contact information available.
        const RelayContact contact = relayFeedbackConfigured ? feedback.contact
            : (wasOn ? RelayContact::Closed : RelayContact::Open);
        bool on = wantsOn && !feedback.fault && (wasOn || contact == RelayContact::Open);
        const int8_t test = relayTest.load();
        if (test == 0) on = false;
        else if (test == 1) on = canCharge(now) && !feedback.fault;  // never pulse on when unsafe
        setRelayOutput(on);
        if (on != wasOn) {
            const String why = test >= 0 ? String("startup/serial relay test")
                : on ? String("owner wants on and sensors are safe") : relayBlockers(now);
            console.printf("[RELAY] -> %s: GPIO%d driven %s (%s), reads %s. Reason: %s.\n", on ? "ON" : "OFF",
                EVWATCH_RELAY_PIN, levelName(on ? RELAY_ON : RELAY_OFF),
                relayOpenDrain.load() ? "open-drain" : "push-pull", levelName(relayPinReadback()),
                why.length() ? why.c_str() : "unknown");
        }
        const bool outputFault = relayOutputReadbackFault(on);
        const RelayContact reported = relayFeedbackConfigured ? feedback.contact
            : (on ? RelayContact::Closed : RelayContact::Open);
        relayState.store(static_cast<uint8_t>(reported) | (relayFeedbackConfigured ? 0 : RELAY_ASSUMED) |
            (on ? RELAY_COMMANDED_ON : 0) | ((feedback.fault || outputFault) ? RELAY_FAULT : 0));
        feedback.expect(on, now);
        wasOn = on;

        const bool red = cutoffLatched.load() || feedback.fault;
        const bool yellow = !red && (status == 2 || alarmTest == Alarm::Yellow);
        const bool green = !red && !yellow && (on || alarmTest == Alarm::Green);
        const bool indicator = indicatorTest.load();
        setOutput(EVWATCH_RED_PIN, (indicator || red) ? HIGH : LOW);
        setOutput(EVWATCH_YELLOW_PIN, (indicator || yellow) ? HIGH : LOW);
        setOutput(EVWATCH_GREEN_PIN, (indicator || green) ? HIGH : LOW);
        const uint32_t yellowElapsed = alarmTest == Alarm::Yellow
            ? millis() - serialYellowStartedAt.load() : now;
        const bool yellowPulse = yellow && (yellowElapsed / 250U) % 2 == 0;
        setOutput(EVWATCH_BUZZER_PIN, (indicator || red || yellowPulse) ? HIGH : LOW);
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}

void resetSavedSettings() {
    provisioning.store(true);
    leaseUntil.store(0);
    if (!prefs.clear()) {
        console.println("[RESET] Could not clear saved settings. Charging disabled.");
        return;
    }
    console.println("[RESET] Wi-Fi and device pairing credentials erased. Restarting.");
    Serial.flush();
    delay(100);
    ESP.restart();
}

void serviceMaintenance(uint32_t now) {
    static bool consoleListening = false;
    static bool otaListening = false;
    static bool otaConfigured = false;
    static bool mdnsRunning = false;
    static uint32_t nextConsoleAttempt = 0;
    if (sizeof(maintenancePassword) < 33) return;

    const bool connected = WiFi.status() == WL_CONNECTED && !provisioning.load();
    if (!connected) {
        if (consoleListening) console.end();
        if (otaListening) ArduinoOTA.end();
        if (mdnsRunning) MDNS.end();
        consoleListening = otaListening = mdnsRunning = false;
        nextConsoleAttempt = now;
        return;
    }

    if (!consoleListening && due(now, nextConsoleAttempt)) {
        consoleListening = console.begin();
        nextConsoleAttempt = now + 5000;
        if (consoleListening) {
            mdnsRunning = MDNS.begin("evwatch");
            console.printf("[MAINTENANCE] Wireless console at %s:2323%s.\n",
                WiFi.localIP().toString().c_str(), mdnsRunning ? " (evwatch.local)" : "");
        }
    }
    if (consoleListening) console.service(maintenancePassword);

    const uint8_t state = relayState.load();
    const uint32_t deadline = leaseUntil.load();
    const bool leaseActive = deadline != 0 && !due(now, deadline);
    const bool otaAllowed = !cloud.installing() && !leaseActive && !(state & RELAY_COMMANDED_ON) &&
        confirmedContact(state) != RelayContact::Closed;
    if (!otaAllowed) {
        if (otaListening) ArduinoOTA.end();
        otaListening = false;
        return;
    }

    if (!otaConfigured) {
        ArduinoOTA.setHostname(deviceName.c_str());
        ArduinoOTA.setPort(3232);
        ArduinoOTA.setMdnsEnabled(false);
        ArduinoOTA.setPassword(maintenancePassword);
        ArduinoOTA.onStart([]() {
            // The uploader is authenticated. The network control loop cannot issue a lease
            // while handle() is transferring the image; the relay task still runs separately.
            maintenanceActive.store(true);
            newControlSession();
            console.println("[OTA] Firmware update started. Charging inhibited.");
        });
        ArduinoOTA.onEnd([]() { console.println("[OTA] Update complete. Rebooting."); });
        ArduinoOTA.onError([](ota_error_t error) { console.printf("[OTA] Update failed: %d\n", error); });
        otaConfigured = true;
    }
    if (!otaListening) {
        ArduinoOTA.begin();
        otaListening = true;
        console.println("[OTA] Ready for authenticated updates while the relay is idle.");
    }
    ArduinoOTA.handle();
    // A successful update reboots. A failed transfer returns here with the old lease revoked.
    maintenanceActive.store(false);
}

void relearnMq135();

void readSerialCommands() {
    static char command[16];
    static size_t length = 0;
    static bool overflow = false;
    static uint32_t lastByte = 0;

    auto dispatch = [&]() {
        if (length == 0 && !overflow) return;
        command[length] = '\0';
        if (!overflow && strcmp(command, "red") == 0) {
            latchRed("Serial red test");
            serialAlarm.store(Alarm::Red);
        } else if (!overflow && strcmp(command, "green") == 0) {
            if (serialAlarm.load() == Alarm::Yellow) serialAlarm.store(Alarm::Auto);
            requestCharging(true, "Serial");
        } else if (!overflow && strcmp(command, "off") == 0) {
            requestCharging(false, "Serial");
        } else if (!overflow && strcmp(command, "yellow") == 0) {
            if (cutoffLatched.load() || (relayState.load() & RELAY_FAULT)) {
                console.println("[ALARM] Red or relay fault latched. Send green after resolving the cause.");
            } else {
                serialYellowStartedAt.store(millis());
                serialAlarm.store(Alarm::Yellow);
                console.println("[ALARM] Yellow test: LED on, buzzer pulsing, charging blocked.");
            }
        } else if (!overflow && strcmp(command, "auto") == 0) {
            serialAlarm.store(Alarm::Auto);
        } else if (!overflow && strcmp(command, "ota recover") == 0) {
            const uint8_t state = relayState.load();
            if (cloud.acknowledgeRecovery(confirmedContact(state) == RelayContact::Open &&
                    !(state & (RELAY_COMMANDED_ON | RELAY_FAULT)))) newControlSession();
        } else if (!overflow && (strcmp(command, "log all") == 0 || strcmp(command, "log sensors") == 0)) {
            console.verbose.store(command[4] == 'a');
            console.println(console.verbose.load() ? "[LOG] Showing all log lines."
                : "[LOG] Showing sensor, relay, alarm and self-test lines only.");
        } else if (!overflow && strcmp(command, "relay test") == 0) {
            if (relayTest.load() >= 0) console.println("[RELAY-TEST] Already running.");
            else if (xTaskCreate(relayTestTask, "relay-test", 3072, nullptr, 1, nullptr) != pdPASS) {
                console.println("[RELAY-TEST] Could not start.");
            }
        } else if (!overflow && strcmp(command, "relay debug") == 0) {
            printRelayDebug();
            printRelayHelp();
        } else if (!overflow && (strcmp(command, "relay drive od") == 0 || strcmp(command, "relay drive pp") == 0)) {
            if (EVWATCH_RELAY_ACTIVE_HIGH && command[12] == 'o') {
                console.println("[RELAY] Open-drain refused: the relay is active-high and needs push-pull to turn on.");
                return;
            }
            relayOpenDrain.store(command[12] == 'o');
            applyRelayDriveMode();
            prefs.putBool("relay_od", relayOpenDrain.load());
            console.printf("[RELAY] Drive mode %s (saved). OFF now %s.\n",
                relayOpenDrain.load() ? "open-drain" : "push-pull",
                relayOpenDrain.load() ? "releases the pin (module pull-up = OFF)" : levelName(RELAY_OFF));
            printRelayDebug();
        } else if (!overflow && strcmp(command, "gas relearn") == 0) {
            relearnMq135();
        } else if (!overflow && strcmp(command, "reset saved") == 0) {
            resetSavedSettings();
        } else {
            console.println("[SERIAL] Commands: green (on), off, yellow, red, auto, relay test, relay debug, relay drive od|pp, log all|sensors, ota recover, gas relearn, reset saved.");
        }
        length = 0;
        overflow = false;
    };

    // Commands work on both USB-C ports: UART and native USB.
    while (Serial.available() || usbSerial.available()) {
        const char byte = static_cast<char>(Serial.available() ? Serial.read() : usbSerial.read());
        lastByte = millis();
        if (byte == '\r' || byte == '\n') dispatch();
        else if (length < sizeof(command) - 1) command[length++] = tolower(static_cast<unsigned char>(byte));
        else overflow = true;
    }
    if (millis() - lastByte >= 100) dispatch();
}

void setPairingSession(const char* key) {
    // The app can identify the first heartbeat made with its newly issued key.
    // Subsequent boot/session rotations use the existing random session generator.
    const String input = String("EVWatch pairing v1:") + key;
    uint8_t digest[32];
    if (mbedtls_sha256(reinterpret_cast<const uint8_t*>(input.c_str()), input.length(), digest, 0) != 0) return;
    for (size_t i = 0; i < 16; ++i) {
        snprintf(controlSession + i * 2, 3, "%02x", static_cast<unsigned>(digest[i]));
    }
}

void notifyStatus(const char* status) {
    if (!chStatus) return;
    chStatus->setValue(status);
    const bool queued = chStatus->notify();
    console.printf("[BLE] Status %s retained (notification %s).\n", status,
        queued ? "requested" : "unavailable");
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
        console.println("[BLE] Android connected.");
        // Stay visible so a second client (setup next to forwarding) can still connect.
        restartAdvertising.store(true);
        // A scan starts on Android's first read of the Wi-Fi list.
        if (chWifi) chWifi->setValue("[]");
        scanResultReady.store(false);
    }

    void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
        telemetrySubscribed.store(false);
        restartAdvertising.store(true);
        console.println("[BLE] Client disconnected.");
    }
};

class StatusCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic*, NimBLEConnInfo&) override {
        console.println("[BLE] App read provisioning status.");
    }
    void onSubscribe(NimBLECharacteristic*, NimBLEConnInfo&, uint16_t value) override {
        console.printf("[BLE] Status notifications %s.\n", (value & 1) ? "enabled" : "disabled");
    }
};

class TelemetryCallbacks : public NimBLECharacteristicCallbacks {
    void onSubscribe(NimBLECharacteristic*, NimBLEConnInfo&, uint16_t value) override {
        telemetrySubscribed.store((value & 1) != 0);
        console.printf("[BLE] Telemetry notifications %s.\n", (value & 1) ? "enabled" : "disabled");
    }
};

char wifiChallenge[33];

bool signBle(const char* key, const std::string& signedText, char* mac) {
    uint8_t digest[32];
    if (mbedtls_sha256(reinterpret_cast<const uint8_t*>(key), strlen(key), digest, 0) != 0) return false;
    char keyHash[65];
    for (size_t i = 0; i < sizeof(digest); ++i) snprintf(keyHash + 2 * i, 3, "%02x", digest[i]);
    if (mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
        reinterpret_cast<const uint8_t*>(keyHash), 64,
        reinterpret_cast<const uint8_t*>(signedText.data()), signedText.size(), digest) != 0) return false;
    for (size_t i = 0; i < sizeof(digest); ++i) snprintf(mac + 2 * i, 3, "%02x", digest[i]);
    return true;
}

void publishProfiles() {
    if (!chProfiles) return;
    JsonDocument doc;
    doc["challenge"] = wifiChallenge;
    // Networks that register devices by MAC address need this fixed Wi-Fi address.
    uint8_t mac[6];
    char macText[18] = "";
    if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
        snprintf(macText, sizeof(macText), "%02X:%02X:%02X:%02X:%02X:%02X",
            mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        doc["mac"] = macText;
    }
    auto list = doc["ssids"].to<JsonArray>();
    for (uint8_t i = 0; i < profiles.count; ++i) list.add(profiles.entries[i].ssid);
    std::string value;
    serializeJson(doc, value);
    chProfiles->setValue(value);
}

class WifiCallbacks : public NimBLECharacteristicCallbacks {
    void onRead(NimBLECharacteristic*, NimBLEConnInfo&) override {
        if (!scanResultReady.load()) rescanRequested.store(true);
    }
};

class CredentialsCallbacks : public NimBLECharacteristicCallbacks {
    void onWrite(NimBLECharacteristic* characteristic, NimBLEConnInfo&) override {
        if (!credentialQueue || !acceptCredentials.exchange(false)) {
            console.println("[BLE] Wi-Fi write ignored: setup closed or another request is pending.");
            return;
        }
        console.println("[BLE] Wi-Fi credentials write received.");
        const std::string value = characteristic->getValue();
        JsonDocument doc;
        const bool parsed = !deserializeJson(doc, value.data(), value.size());
        const char* ssid = doc["ssid"] | "";
        const char* password = doc["password"] | "";
        const char* key = doc["device_key"] | "";
        const char* ticket = doc["ticket"] | "";
        Credentials message{};
        if (!parsed || (!*ssid && !validKey(key)) || strlen(ssid) >= sizeof(message.ssid) ||
            strlen(password) >= sizeof(message.password) || (!validKey(key) && !validKey(ticket))) {
            console.println("[BLE] Wi-Fi write rejected: invalid JSON or missing/invalid fields.");
            notifyStatus("failed");
            acceptCredentials.store(true);
            return;
        }
        strlcpy(message.ssid, ssid, sizeof(message.ssid));
        strlcpy(message.password, password, sizeof(message.password));
        strlcpy(message.key, key, sizeof(message.key));
        strlcpy(message.ticket, ticket, sizeof(message.ticket));
        notifyStatus("connecting");
        xQueueOverwrite(credentialQueue, &message);
    }
};

void refreshWifiChallenge() {
    uint8_t random[16];
    esp_fill_random(random, sizeof(random));
    for (size_t i = 0; i < sizeof(random); ++i) snprintf(wifiChallenge + i * 2, 3, "%02x", unsigned(random[i]));
    publishProfiles();
}

void startBle() {
    if (bleRunning || !credentialQueue) return;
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
    chStatus->setCallbacks(new StatusCallbacks());
    chStatus->setValue("idle");
    auto* name = service->createCharacteristic(DEVICE_NAME_UUID, NIMBLE_PROPERTY::READ);
    name->setValue(deviceName.c_str());
    chProfiles = service->createCharacteristic(PROFILES_UUID, NIMBLE_PROPERTY::READ);
    refreshWifiChallenge();
    chTelemetry = service->createCharacteristic(TELEMETRY_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
    chTelemetry->setCallbacks(new TelemetryCallbacks());
    chTelemetry->setValue("{}");
    auto* advertising = NimBLEDevice::getAdvertising();
    advertising->setName(deviceName.c_str());
    NimBLEAdvertisementData scanResponse;
    scanResponse.setCompleteServices(NimBLEUUID(SERVICE_UUID));
    advertising->setScanResponseData(scanResponse);
    advertising->enableScanResponse(true);
    rescanRequested.store(false);
    scanResultReady.store(false);
    bleRunning = true;
    console.printf("[BLE] %s: %s\n", advertising->start() ? "Advertising" : "Advertising failed", deviceName.c_str());
}

void stopBle() {
    if (!bleRunning) return;
    acceptCredentials.store(false);
    NimBLEDevice::deinit(true);
    chWifi = chStatus = chTelemetry = chProfiles = nullptr;
    telemetrySubscribed.store(false);
    bleRunning = false;
    restartAdvertising.store(false);
    rescanRequested.store(false);
    scanResultReady.store(false);
    xQueueReset(credentialQueue);
}

void openWifiSetup(bool automatic) {
    startBle();
    if (!bleRunning) return;
    automaticSetup = automatic;
    bleDeadline = automatic ? 0 : millis() + PROVISION_WINDOW_MS;
    refreshWifiChallenge();
    scanResultReady.store(false);
    chWifi->setValue("[]");
    acceptCredentials.store(true);
    console.println(automatic ? "[BLE] Saved Wi-Fi unavailable. Setup open." : "[BLE] Setup open for five minutes.");
}

const char* securityLabel(wifi_auth_mode_t mode);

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
                if (ssid != item["ssid"].as<String>()) continue;
                duplicate = true;
                // Campus networks repeat one SSID on many access points; show the strongest.
                if (WiFi.RSSI(i) > item["rssi"].as<int>()) item["rssi"] = WiFi.RSSI(i);
            }
            if (duplicate) continue;
            JsonObject item = networks.add<JsonObject>();
            item["ssid"] = ssid;
            item["rssi"] = WiFi.RSSI(i);
            item["sec"] = securityLabel(WiFi.encryptionType(i));
            if (measureJson(doc) > 500) {
                networks.remove(networks.size() - 1);
                break;
            }
        }
        String output;
        serializeJson(doc, output);
        if (chWifi) {
            chWifi->setValue(output.c_str());
            chWifi->notify();
            scanResultReady.store(true);
            rescanRequested.store(false);
            console.printf("[BLE] Wi-Fi scan complete, %u networks retained.\n",
                static_cast<unsigned>(networks.size()));
        }
        WiFi.scanDelete();
        return;
    }
    if (!rescanRequested.exchange(false)) return;
    console.println("[BLE] Wi-Fi scan requested by app.");
    // The radio can't scan while it is trying a saved network; pause that attempt.
    if (WiFi.status() != WL_CONNECTED) WiFi.disconnect(false, false);
    WiFi.scanDelete();
    const int result = WiFi.scanNetworks(true, false);
    wifiScanning = result == WIFI_SCAN_RUNNING || result >= 0;
    if (!wifiScanning) {
        scanResultReady.store(true);
        if (chWifi) {
            chWifi->setValue("[]");
            chWifi->notify();
        }
        console.println("[BLE] Wi-Fi scan could not start.");
    }
}

void beginWifi(const char* ssid, const char* password) {
    WiFi.disconnect(false, false);
    joinFailureReason.store(0);
    joinFailureCount.store(0);
    joinAssociated.store(false);
    // Campus networks have many access points: scan every channel and join the strongest one.
    WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
    WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);
    WiFi.begin(ssid, password, 0, nullptr, false);
    // WiFi.begin() clears the SAE settings. WPA3-only networks need PMF and often hash-to-element.
    wifi_config_t conf{};
    esp_err_t err = esp_wifi_get_config(WIFI_IF_STA, &conf);
    if (err == ESP_OK) {
        conf.sta.pmf_cfg.capable = true;
        conf.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
        err = esp_wifi_set_config(WIFI_IF_STA, &conf);
    }
    if (err == ESP_OK) err = esp_wifi_connect();
    console.printf("[WIFI] Join requested for \"%s\" (%s).\n", ssid, err == ESP_OK ? "started" : esp_err_to_name(err));
}

// Status text the app maps to a specific setup message.
const char* joinFailureStatus() {
    switch (joinFailureReason.load()) {
        case WIFI_REASON_AUTH_FAIL:
        case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_HANDSHAKE_TIMEOUT:
        case WIFI_REASON_MIC_FAILURE:
            return "failed:password";
        case WIFI_REASON_NO_AP_FOUND:
            return "failed:not_found";
        case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
        case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
            return "failed:security";
        case WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD:
            return "failed:weak_signal";
        case 0:
            // Joined the access point but never got an address: usually device registration or DHCP limits.
            return joinAssociated.load() ? "failed:no_ip" : "failed:timeout";
        default:
            return joinAssociated.load() ? "failed:no_ip" : "failed:rejected";
    }
}

const char* securityLabel(wifi_auth_mode_t mode) {
    switch (mode) {
        case WIFI_AUTH_OPEN: return "open";
        case WIFI_AUTH_WEP: return "wep";
        case WIFI_AUTH_WPA_PSK:
        case WIFI_AUTH_WPA2_PSK:
        case WIFI_AUTH_WPA_WPA2_PSK: return "wpa2";
        case WIFI_AUTH_WPA3_PSK:
        case WIFI_AUTH_WPA3_EXT_PSK:
        case WIFI_AUTH_WPA3_EXT_PSK_MIXED_MODE: return "wpa3";
        case WIFI_AUTH_WPA2_WPA3_PSK: return "wpa2/wpa3";
        case WIFI_AUTH_OWE: return "owe";
        case WIFI_AUTH_WPA2_ENTERPRISE:
        case WIFI_AUTH_WPA3_ENTERPRISE:
        case WIFI_AUTH_WPA2_WPA3_ENTERPRISE:
        case WIFI_AUTH_WPA3_ENT_192:
        case WIFI_AUTH_WPA_ENTERPRISE: return "enterprise";
        default: return "other";
    }
}

void selectWifiProfile(uint8_t index) {
    wifiProfileIndex = index;
    hadWifiConnection = false;
    ++wifiProfilesTried;
    wifiSsid = profiles.entries[index].ssid;
    wifiPassword = profiles.entries[index].password;
    WiFi.setAutoReconnect(false);
    beginWifi(wifiSsid.c_str(), wifiPassword.c_str());
    wifiOfflineSince = millis();
    console.printf("[WIFI] Trying saved network %u of %u.\n", index + 1, profiles.count);
}

bool saveWifiProfile(const Credentials& credentials) {
    WifiProfiles updated = profiles;
    uint8_t index = 0;
    while (index < updated.count && strcmp(updated.entries[index].ssid, credentials.ssid) != 0) ++index;
    if (index == MAX_WIFI_PROFILES) return false;
    if (index == updated.count) ++updated.count;
    for (; index > 0; --index) updated.entries[index] = updated.entries[index - 1];
    strlcpy(updated.entries[0].ssid, credentials.ssid, sizeof(updated.entries[0].ssid));
    strlcpy(updated.entries[0].password, credentials.password, sizeof(updated.entries[0].password));
    strlcpy(updated.key, credentials.key, sizeof(updated.key));
    if (prefs.putBytes("wifi_profiles", &updated, sizeof(updated)) != sizeof(updated)) return false;
    profiles = updated;
    publishProfiles();
    return true;
}

void processProvisioning(uint32_t now) {
    if (!bleRunning) return;
    if (restartAdvertising.exchange(false)) NimBLEDevice::startAdvertising();
    if (joiningWifi) {
        const bool hasIp = wifiIpGeneration.load() != joinIpBaseline &&
            WiFi.status() == WL_CONNECTED && WiFi.SSID() == candidate.ssid &&
            WiFi.localIP() != IPAddress(0, 0, 0, 0);
        if (hasIp && saveWifiProfile(candidate)) {
            wifiSsid = candidate.ssid;
            wifiPassword = candidate.password;
            deviceKey = candidate.key;
            if (!candidate.ticket[0]) setPairingSession(candidate.key);
            wifiProfileIndex = 0;
            wifiProfilesTried = 0;
            acceptCredentials.store(true);
            candidate = {};
            joiningWifi = false;
            xQueueReset(credentialQueue);
            provisioning.store(false);
            WiFi.setAutoReconnect(false);
            console.printf("[WIFI] IP assigned: %s. Credentials saved.\n", WiFi.localIP().toString().c_str());
            notifyStatus("connected");
            automaticSetup = false;
            bleDeadline = millis() + 60000;
            provisioningHeartbeatPending = true;
            nextSample = millis();
            nextControlPoll = millis();
        } else if (!hasIp && joinFailureCount.load() == 1 && !joinRetried) {
            // One retry covers a transient handshake loss; a second failure is reported right away.
            joinRetried = true;
            console.printf("[WIFI] Join attempt failed (reason=%d); retrying once.\n", joinFailureReason.load());
            esp_wifi_connect();
        } else if (hasIp || due(now, wifiDeadline) || joinFailureCount.load() >= 2) {
            const char* failure = hasIp ? "failed" : joinFailureStatus();
            console.printf("[WIFI] %s (%s, last reason=%d).\n",
                hasIp ? "Could not save Wi-Fi settings" : "Provisioning join failed", failure, joinFailureReason.load());
            candidate = {};
            acceptCredentials.store(true);
            if (bleDeadline) bleDeadline = millis() + 60000;
            joiningWifi = false;
            if (profiles.count) {
                wifiProfilesTried = 0;
                selectWifiProfile(wifiProfileIndex);
                provisioning.store(false);
            } else {
                WiFi.disconnect(false, false);
            }
            notifyStatus(failure);
        }
        return;
    }
    if (bleDeadline && due(now, bleDeadline) && uxQueueMessagesWaiting(credentialQueue) == 0) {
        bleDeadline = 0;
        console.println("[BLE] Closing Bluetooth setup.");
        acceptCredentials.store(false);
    }
    if (xQueueReceive(credentialQueue, &candidate, 0) == pdTRUE) {
        // A paired board needs an owner ticket, except right after a physical BOOT press, when the
        // app may replace the pairing key (re-pair). An unpaired board accepts first pairing.
        const bool physicalSetup = physicalSetupUntil != 0 && !due(now, physicalSetupUntil);
        if (candidate.ticket[0] || (validKey(deviceKey.c_str()) && !physicalSetup)) {
            char expected[65];
            const std::string text = std::string("evwatch-wifi-add-v1:") + wifiChallenge + ":" + candidate.ssid;
            uint8_t mismatch = 0;
            const bool signedOk = validKey(deviceKey.c_str()) && signBle(deviceKey.c_str(), text, expected);
            if (signedOk) {
                for (size_t i = 0; i < 64; ++i) mismatch |= expected[i] ^ candidate.ticket[i];
            }
            if (!signedOk || mismatch) {
                console.println("[BLE] Add Wi-Fi ticket rejected: missing pairing or signature/challenge mismatch.");
                candidate = {};
                // The board's pairing key doesn't match the server's: only a BOOT reset and re-adding fixes it.
                notifyStatus("failed:pairing");
                acceptCredentials.store(true);
                return;
            }
            strlcpy(candidate.key, deviceKey.c_str(), sizeof(candidate.key));
            refreshWifiChallenge();
        }
        if (!candidate.ticket[0]) {
            // First-time pairing is independent of the Wi-Fi profile transaction.
            if (prefs.putString("pairing_key", candidate.key) != strlen(candidate.key)) {
                console.println("[BLE] Could not save the pairing key.");
                candidate = {};
                notifyStatus("failed");
                acceptCredentials.store(true);
                return;
            }
            deviceKey = candidate.key;
            if (profiles.count) {
                // Saved networks carry the key too; keep them in step so a reboot can't restore the old one.
                WifiProfiles updated = profiles;
                strlcpy(updated.key, candidate.key, sizeof(updated.key));
                if (prefs.putBytes("wifi_profiles", &updated, sizeof(updated)) == sizeof(updated)) profiles = updated;
            }
            physicalSetupUntil = 0;
            console.println("[BLE] Pairing key saved. Bluetooth telemetry can run without Wi-Fi.");
            if (!candidate.ssid[0]) {
                candidate = {};
                notifyStatus("paired");
                acceptCredentials.store(true);
                return;
            }
        }
        bool known = false;
        for (uint8_t i = 0; i < profiles.count; ++i) known |= strcmp(profiles.entries[i].ssid, candidate.ssid) == 0;
        if (!known && profiles.count == MAX_WIFI_PROFILES) {
            candidate = {};
            console.println("[WIFI] Saved network list is full.");
            notifyStatus("failed");
            acceptCredentials.store(true);
            return;
        }
        provisioning.store(true);
        leaseUntil.store(0);
        newControlSession();
        WiFi.scanDelete();
        wifiScanning = false;
        WiFi.setAutoReconnect(false);
        console.println("[WIFI] Starting Bluetooth-requested join (30-second timeout).");
        joinIpBaseline = wifiIpGeneration.load();
        beginWifi(candidate.ssid, candidate.password);
        joiningWifi = true;
        joinRetried = false;
        wifiDeadline = millis() + 30000;
        return;
    }
    if (acceptCredentials.load()) processWifiScan();
}

void publishBleTelemetry() {
    if (!chTelemetry || !sampleCollected) return;
    static const char* lastOutcome = nullptr;
    const auto reportOutcome = [](const char* outcome) {
        if (lastOutcome && strcmp(lastOutcome, outcome) == 0) return;
        lastOutcome = outcome;
        console.printf("[BLE] Telemetry: %s.\n", outcome);
    };
    if (bleSequence == bleSequenceLimit) {
        Preferences counters;
        if (!counters.begin("evwatch_ble", false)) {
            reportOutcome("could not open sequence storage");
            return;
        }
        const uint32_t previous = counters.getUInt("seq", 0);
        if (previous > UINT32_MAX - 1024 ||
            counters.putUInt("seq", previous + 1024) != sizeof(uint32_t)) {
            reportOutcome("could not reserve sample sequence");
            return;
        }
        bleSequence = previous;
        bleSequenceLimit = previous + 1024;
    }
    JsonDocument sample;
    sample["deviceId"] = deviceName;
    sample["seq"] = ++bleSequence;
    if (sensorSnapshot.t) sample["t"] = sensorSnapshot.t;
    if (isfinite(sensorSnapshot.rTemp)) sample["r_temp"] = sensorSnapshot.rTemp;
    if (isfinite(sensorSnapshot.temp)) sample["temp"] = sensorSnapshot.temp;
    sample["mq135"] = sensorSnapshot.mq135;
    if (snapshotHasTvoc) sample["tvocs"] = sensorSnapshot.tvocs;
    const int status = sensorStatus.load();
    if (status) sample["status"] = status;
    std::string payload;
    serializeJson(sample, payload);

    JsonDocument envelope;
    envelope["payload"] = payload;
    std::string value;
    serializeJson(envelope, value);
    chTelemetry->setValue(value);
    if (telemetrySubscribed.load()) {
        reportOutcome(chTelemetry->notify() ? "sample notification queued" : "notification failed; sample readable");
    } else {
        reportOutcome("sample ready for readback");
    }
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

// MQ135 raw output depends on the module, its load resistor and ADC wiring, so gas alarms are
// relative to this board's learned clean-air level instead of fixed raw counts.
constexpr uint32_t MQ135_WARMUP_MS = 120000;
constexpr uint32_t MQ135_LEARN_SAMPLES = 60;
float mq135Baseline = NAN, mq135SavedBaseline = NAN;
double mq135LearnSum = 0;
uint32_t mq135LearnCount = 0, mq135SavedAt = 0;

void relearnMq135() {
    mq135Baseline = NAN;
    mq135LearnSum = 0;
    mq135LearnCount = 0;
    prefs.remove("mq_base");
    console.println("[MQ135] Relearning the clean-air baseline. Keep the sensor in clean air.");
}

#ifndef EVWATCH_MQ135_SUPPLY_V
#define EVWATCH_MQ135_SUPPLY_V 5.0f  // MQ135 module VCC (sets the load-resistor reference).
#endif
#ifndef EVWATCH_MQ135_DIVIDER
#define EVWATCH_MQ135_DIVIDER 1.0f   // ADC volts / AO volts: 1.0 direct, 0.667 for a 10k/20k divider.
#endif

// Sensor resistance up to a constant: Rs ∝ (Vc - Vout) / Vout. The ADC reads ~3.1 V full scale.
float mq135Resistance(float raw) {
    const float volts = max(raw, 1.0f) * 3.1f / 4095.0f / EVWATCH_MQ135_DIVIDER;
    return max(EVWATCH_MQ135_SUPPLY_V - volts, 0.01f) / volts;
}

// Rough CO2-equivalent from the datasheet curve (ppm ∝ (Rs/R0)^-2.77), taking the learned
// clean-air baseline as ~400 ppm. Only meaningful relative to that baseline.
float mq135EquivalentPpm(int raw) {
    if (!isfinite(mq135Baseline)) return NAN;
    return 400.0f * powf(mq135Resistance(raw) / mq135Resistance(mq135Baseline), -2.769f);
}

// Returns 0 normal, 1 warning, 2 critical, or -1 while the sensor warms up or learns its baseline.
// Levels: warning at Rs/R0 <= 0.72 (~1000 ppm CO2-eq, poor air), critical at <= 0.52 (~2500 ppm-eq,
// about double the sensor response). Alarms are relative to this board's clean-air baseline,
// as published battery off-gas detectors do, because MQ135 output varies per sensor.
int mq135Level(int raw, uint32_t now) {
    if (raw >= 4000) return 2;  // Near ADC full scale: the reading is out of range.
    if (now < MQ135_WARMUP_MS) return -1;
    if (!isfinite(mq135Baseline)) {
        mq135LearnSum += raw;
        if (++mq135LearnCount % 15 == 0 && mq135LearnCount < MQ135_LEARN_SAMPLES) {
            console.printf("[MQ135] Learning clean-air baseline (%lu/%lu).\n",
                static_cast<unsigned long>(mq135LearnCount), static_cast<unsigned long>(MQ135_LEARN_SAMPLES));
        }
        if (mq135LearnCount < MQ135_LEARN_SAMPLES) return -1;
        mq135Baseline = mq135LearnSum / mq135LearnCount;
        console.printf("[MQ135] Clean-air baseline learned: %.0f raw.\n", mq135Baseline);
    }
    const float ratio = mq135Resistance(raw) / mq135Resistance(mq135Baseline);
    const int result = ratio <= 0.52f ? 2 : (ratio <= 0.72f ? 1 : 0);
    if (result == 0) {
        // Follow sensor drift: quickly toward cleaner air, very slowly upward (6 h time constant).
        mq135Baseline += (raw - mq135Baseline) * (raw < mq135Baseline ? 1.0f / 600 : 1.0f / 21600);
    }
    if (!isfinite(mq135SavedBaseline) || (fabsf(mq135Baseline - mq135SavedBaseline) > mq135SavedBaseline * 0.02f &&
            now - mq135SavedAt >= 600000)) {
        if (prefs.putFloat("mq_base", mq135Baseline) == sizeof(float)) {
            mq135SavedBaseline = mq135Baseline;
            mq135SavedAt = now;
        }
    }
    return result;
}

void sampleNow() {
    const uint32_t now = millis();
    if (i2cReady && !mlxPresent.load() && due(now, nextMlxRetry)) {
        nextMlxRetry = now + MLX_RETRY_MS;
        mlxPresent.store(mlx.begin());
        console.printf("[I2C] MLX90614 at 0x5A: %s\n",
            mlxPresent.load() ? "found" : "not responding");
    }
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
    const float gasPpm = mq135EquivalentPpm(reading.mq135);
    (void)values;
    (void)gasPpm;  // Teleplot lines are printed by printTeleplot() once per second.

    if (!ambientValid || !batteryValid) {
        lastSafeSample.store(0);
        sensorStatus.store(rapidTvocAlert ? 3 : 0);
        if (mlxPresent.exchange(false)) {
            nextMlxRetry = millis() + MLX_RETRY_MS;
            console.println("[READ] MLX90614 returned invalid temperatures. Charging inhibited until valid readings resume.");
        }
        return;
    }

    const int batteryLevel = level(reading.temp, 40, 50);
    const int roomLevel = level(reading.rTemp, 40, 50);
    const int mqLevel = mq135Level(reading.mq135, millis());
    const bool gasReady = mqLevel >= 0;
    const int gasLevel = gasReady ? mqLevel : 0;
    const int tvocLevel = sgpHealthy ? level(reading.tvocs, 1500, 3000) : 0;
    if (rapidTvocAlert || batteryLevel == 2 || (gasLevel == 2 && tvocLevel == 2)) {
        reading.status = 3;
        static char reason[96];
        if (rapidTvocAlert) snprintf(reason, sizeof(reason), "TVOC spike");
        else if (batteryLevel == 2) snprintf(reason, sizeof(reason), "battery %.1f C (>50)", reading.temp);
        else snprintf(reason, sizeof(reason), "gas critical (MQ135 %d) AND TVOC %d ppb (>3000)",
            reading.mq135, reading.tvocs);
        latchRed(reason);
    } else if (max(max(batteryLevel, roomLevel), max(gasLevel, tvocLevel)) >= 1) {
        reading.status = 2;
    }

    // Publish alerts even when another sensor is warming up.
    sensorStatus.store((!sgpHealthy || !gasReady) && reading.status == 1 ? 0 : reading.status);
    // Yellow keeps charging; red (status 3) latches the cutoff above.
    lastSafeSample.store(reading.status < 3 ? millis() : 0);
    if (!snapshotHasTvoc) {
        console.println(sgpWarmingUp ? "[READ] Skipped: SGP30 warming up."
            : "[READ] Skipped: SGP30 TVOC unavailable.");
        return;
    }
    portENTER_CRITICAL(&readingsLock);
    if (readingCount == BUFFER_CAPACITY) {
        memmove(readings, readings + 1, sizeof(Reading) * (BUFFER_CAPACITY - 1));
        --readingCount;
    }
    readings[readingCount++] = reading;
    portEXIT_CRITICAL(&readingsLock);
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
        const bool changed = strcmp(lastResult.outcome, unavailable) != 0;
        record(unavailable, 0);
        if (changed) console.printf("[HTTP] %s skipped: %s\n", request, unavailable);
        return false;
    }

    // One TLS connection is kept open and reused, so each report takes a few hundred ms
    // instead of a 2-3 s handshake. The server then sees the board about once a second.
    static WiFiClientSecure client;
    static bool clientConfigured = false;
    if (!clientConfigured) {
        client.setCACert(ROOT_CA);
        client.setHandshakeTimeout(3);
        clientConfigured = true;
    }
    HTTPClient http;
    http.setReuse(true);
    http.setConnectTimeout(2000);
    http.setTimeout(2000);
    if (!http.begin(client, url)) {
        record("setup_failed", 0);
        console.printf("[HTTP] %s failed: client setup\n", request);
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
        console.printf("[HTTP] %s accepted: HTTP %d\n", request, status);
        if (response) *response = http.getString();
    } else if (status < 0) {
        char tlsMessage[128]{};
        const int tlsError = client.lastError(tlsMessage, sizeof(tlsMessage));
        constexpr uint32_t caps = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
        console.printf("[HTTP] %s transport code=%d (%s) tls=%d (%s) internal_heap=%u largest_block=%u rssi=%ld dBm unix_time=%lld\n",
            request, status, HTTPClient::errorToString(status).c_str(), tlsError,
            tlsError ? tlsMessage : "no TLS error recorded",
            static_cast<unsigned>(heap_caps_get_free_size(caps)),
            static_cast<unsigned>(heap_caps_get_largest_free_block(caps)),
            static_cast<long>(WiFi.RSSI()), static_cast<long long>(time(nullptr)));
    } else {
        // Response bodies and request headers can contain sensitive data.
        console.printf("[HTTP] %s failed: HTTP code=%d\n", request, status);
    }
    // A failed request may leave a broken socket; start fresh next time.
    if (status < 0) client.stop();
    http.end();
    return success;
}

void pollCharging() {
    const uint32_t started = millis();
    JsonDocument report;
    report["session"] = controlSession;
    const uint8_t state = relayState.load();
    lastHeartbeatRelayState = state;
    const RelayContact contact = confirmedContact(state);
    const bool commandedOn = state & RELAY_COMMANDED_ON;
    if (relayFeedbackConfigured) report["relayFeedback"] = true;
    else report["relayFeedback"] = "commanded";  // contact == command, not verified
    report["commandedOn"] = commandedOn;
    report["relayFault"] = (state & RELAY_FAULT) != 0;
    if (contact == RelayContact::Unknown) report["on"] = nullptr;
    else report["on"] = contact == RelayContact::Closed;
    report["control"] = "local";
    report["desiredOn"] = userWantsOn.load();
    report["appliedCommand"] = appliedCommand.load();
    report["ready"] = readyForLease(started, state);
    report["cutoff"] = cutoffLatched.load();
    if (selfTestDone.load()) report["selfTest"] = selfTestResult;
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
    if (!postJson(CONTROL_URL, body, &response)) return;
    lastDirectHeartbeat = millis();
    directHeartbeatSeen = true;
    if (provisioningHeartbeatPending) {
        provisioningHeartbeatPending = false;
        console.printf("[SUPABASE] First authenticated heartbeat accepted for %s.\n", deviceName.c_str());
    }

    JsonDocument reply;
    if (deserializeJson(reply, response)) {
        console.println("[HTTP] heartbeat response unreadable.");
        return;
    }
    // The server relays the owner's latest On/Off; the board applies each command once.
    JsonObject command = reply["command"];
    if (!command.isNull() && command["id"].is<uint32_t>() && command["on"].is<bool>() &&
        command["id"].as<uint32_t>() > appliedCommand.load()) {
        appliedCommand.store(command["id"].as<uint32_t>());
        requestCharging(command["on"].as<bool>(), "app");
    }

}

// SGP30 TVOC measurement and the rapid-rise check; called once per second by sensorTask.
void serviceSgp30(uint32_t now) {
    if (sgpPresent) {
        lastIaq = now;
        // Keep the IAQ measurement cadence during warm-up and discard its dummy readings.
        const bool measured = sgp.IAQmeasure();
        if (sgpWarmingUp && measured && now - sgpInitializedAt >= SGP30_FIRST_LIVE_MEASUREMENT_MS) {
            sgpWarmingUp = false;
            console.println("[SGP30] Warm-up complete.");
        }
        sgpHealthy = measured && !sgpWarmingUp;
        if (sgpHealthy) {
            lastTvoc = sgp.TVOC;
            rapidTvocAlert = tvocRise.sample(sgp.TVOC, millis());
            if (rapidTvocAlert) {
                sensorStatus.store(3);
                lastSafeSample.store(0);
                static char reason[96];
                snprintf(reason, sizeof(reason), "TVOC spike %d ppb (>3000) rising %ld ppb/s (>1000)",
                    lastTvoc, static_cast<long>(tvocRise.lastRatePerS));
                latchRed(reason);
            }
        } else {
            tvocRise.reset();
            rapidTvocAlert = false;
            if (sensorStatus.load() == 1) sensorStatus.store(0);
        }
    }

}

// One line per second: every sensor value, the TVOC rise calculation against the cutoff
// limits, the sensor status, and the relay command with the real GPIO level.
void printSensorDebug() {
    portENTER_CRITICAL(&diagnosticsLock);
    const Reading sample = sensorSnapshot;
    const bool haveTvoc = snapshotHasTvoc;
    portEXIT_CRITICAL(&diagnosticsLock);
    const int status = sensorStatus.load();
    const char* statusText = status == 1 ? "green" : status == 2 ? "yellow" : status == 3 ? "RED" : "not-ready";

    char tvocText[160];
    if (!haveTvoc) {
        snprintf(tvocText, sizeof(tvocText), "tvoc=n/a(%s)", sgpWarmingUp ? "warming up" : "unavailable");
    } else if (!tvocRise.lastValid) {
        snprintf(tvocText, sizeof(tvocText), "tvoc=%dppb rise=n/a(first reading)", sample.tvocs);
    } else {
        const bool overLevel = sample.tvocs > TvocRise::LIMIT_PPB;
        const bool overRate = tvocRise.lastRatePerS > TvocRise::LIMIT_PPB_PER_S;
        snprintf(tvocText, sizeof(tvocText),
            "tvoc=%dppb rise=%+ldppb/%lums=%+ldppb/s [>%uppb:%s AND >%ldppb/s:%s => trip:%s]",
            sample.tvocs, static_cast<long>(tvocRise.lastRise), static_cast<unsigned long>(tvocRise.lastElapsedMs),
            static_cast<long>(tvocRise.lastRatePerS), TvocRise::LIMIT_PPB, overLevel ? "yes" : "no",
            static_cast<long>(TvocRise::LIMIT_PPB_PER_S), overRate ? "yes" : "no",
            overLevel && overRate ? "YES" : "no");
    }
    const float gasPpm = mq135EquivalentPpm(sample.mq135);
    const uint8_t state = relayState.load();
    const bool commandedOn = state & RELAY_COMMANDED_ON;
    const int read = relayPinReadback();
    const int expected = commandedOn ? RELAY_ON : RELAY_OFF;
    const String blockers = relayBlockers(millis());
    console.printf("[SENS] amb=%.1fC obj=%.1fC mq135=%d(~%.0fppm) %s status=%s | relay cmd=%s gpio%d=%s read=%s%s "
        "mode=%s owner=%s cutoff=%d red=%s blockers=%s\n",
        sample.rTemp, sample.temp, sample.mq135, isfinite(gasPpm) ? gasPpm : -1.0f, tvocText, statusText,
        commandedOn ? "ON" : "OFF", EVWATCH_RELAY_PIN, levelName(expected),
        read < 0 ? "n/a" : levelName(read), read >= 0 && read != expected ? "(MISMATCH)" : "",
        relayOpenDrain.load() ? "open-drain" : "push-pull", userWantsOn.load() ? "on" : "off",
        cutoffLatched.load(), cutoffLatched.load() ? redReason.load() : "none",
        blockers.length() ? blockers.c_str() : "none");
}

// Teleplot V2 (VS Code extension / teleplot.fr). `>key:value` plots, `>key:text|t` is a state,
// `>ATTR|` sets unit/color, `>TH|` draws a dashed threshold line, `>DASH|` lays out one full-screen
// dashboard. Dashboard lines only apply when they change, so resending them is harmless and keeps
// any layout edits made by hand. Teleplot has no icon support: titles and states use emoji.
void sendTeleplotDashboard() {
    static const char* const lines[] = {
        // Units, colors and tooltips
        ">ATTR|battery_temp|unit=°C|color=orange|desc=Battery surface (MLX90614 object)",
        ">ATTR|room_temp|unit=°C|color=teal|desc=Room (MLX90614 ambient)",
        ">ATTR|tvoc|unit=ppb|color=purple|desc=SGP30 total VOC",
        ">ATTR|tvoc_rise|unit=ppb/s|color=magenta|desc=TVOC change per second",
        ">ATTR|mq135_ppm|unit=ppm|color=brown|desc=MQ135 rough CO2-equivalent",
        ">ATTR|mq135_raw|color=gray|desc=MQ135 ADC reading",
        ">ATTR|relay_cmd|min=0|max=1|color=green|desc=1 = firmware commands the relay ON",
        ">ATTR|relay_pin|min=0|max=1|color=blue|desc=GPIO level read back from the relay pin",
        ">ATTR|sensor_status|min=0|max=3|color=red|desc=0 not ready, 1 green, 2 yellow, 3 red",
        ">ATTR|wifi_rssi|unit=dBm|color=steelblue|desc=Wi-Fi signal strength",
        // Cutoff and warning limits as dashed lines
        ">TH|tvoc:cutoff>3000,red",
        ">TH|tvoc_rise:cutoff>1000,red",
        ">TH|battery_temp:warning>40,orange",
        ">TH|battery_temp:cutoff>50,red",
        // Old dashboard (with the status tiles) removed; it stays deleted while this repeats.
        ">DASH|🔋 EVWatch:none",
        // Full-screen layout: 3 equal graphs per row, 2 rows.
        ">DASH|🔋 EVWatch Live:column",
        ">DASH|🔋 EVWatch Live/#gas:row|h=1",
        ">DASH|🔋 EVWatch Live/#gas/🧪 TVOC:chart:tvoc|w=1",
        ">DASH|🔋 EVWatch Live/#gas/📈 TVOC rise:chart:tvoc_rise|w=1",
        ">DASH|🔋 EVWatch Live/#gas/🌡️ Temperatures:chart:battery_temp,room_temp|w=1",
        ">DASH|🔋 EVWatch Live/#system:row|h=1",
        ">DASH|🔋 EVWatch Live/#system/💨 Gas MQ135:chart:mq135_ppm|w=1",
        ">DASH|🔋 EVWatch Live/#system/⚡ Relay:chart:relay_cmd,relay_pin|w=1",
        ">DASH|🔋 EVWatch Live/#system/🚦 Air status:chart:sensor_status|w=1",
    };
    for (const char* line : lines) console.println(line);
}

void printTeleplot() {
    static uint8_t dashboardCountdown = 0;
    if (dashboardCountdown-- == 0) {  // at boot, then every 10 s for a viewer that opens later
        dashboardCountdown = 9;
        sendTeleplotDashboard();
    }
    portENTER_CRITICAL(&diagnosticsLock);
    const Reading sample = sensorSnapshot;
    const bool haveTvoc = snapshotHasTvoc;
    portEXIT_CRITICAL(&diagnosticsLock);
    const int status = sensorStatus.load();
    const uint8_t state = relayState.load();
    const bool commandedOn = state & RELAY_COMMANDED_ON;
    const int read = relayPinReadback();
    const float gasPpm = mq135EquivalentPpm(sample.mq135);

    // Graphs
    if (isfinite(sample.temp)) console.printf(">battery_temp:%.1f§°C\n", sample.temp);
    if (isfinite(sample.rTemp)) console.printf(">room_temp:%.1f§°C\n", sample.rTemp);
    console.printf(">mq135_raw:%d\n", sample.mq135);
    if (isfinite(gasPpm)) console.printf(">mq135_ppm:%.0f§ppm\n", gasPpm);
    if (haveTvoc) console.printf(">tvoc:%d§ppb\n", sample.tvocs);
    if (tvocRise.lastValid) console.printf(">tvoc_rise:%ld§ppb/s\n", static_cast<long>(tvocRise.lastRatePerS));
    console.printf(">relay_cmd:%d\n", commandedOn ? 1 : 0);
    if (read >= 0) console.printf(">relay_pin:%d\n", read);
    console.printf(">sensor_status:%d\n", status);
    console.printf(">wifi_rssi:%ld§dBm\n", static_cast<long>(WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : -100));

}

// Reads every sensor once per second on its own timer, so network calls in loop() can't
// slow the sampling or stretch the TVOC rise measurement.
std::atomic<bool> sampleReady{false};
void sensorTask(void*) {
    TickType_t wake = xTaskGetTickCount();
    while (true) {
        serviceSgp30(millis());
        sampleNow();
        printSensorDebug();
        printTeleplot();
        sampleReady.store(true);
        vTaskDelayUntil(&wake, pdMS_TO_TICKS(SAMPLE_MS));
    }
}

void uploadReadings() {
    static Reading pending[BUFFER_CAPACITY];
    portENTER_CRITICAL(&readingsLock);
    const int count = readingCount;
    memcpy(pending, readings, sizeof(Reading) * count);
    portEXIT_CRITICAL(&readingsLock);
    if (!count) return;
    JsonDocument doc;
    JsonArray batch = doc.to<JsonArray>();
    for (int i = 0; i < count; ++i) {
        const Reading& reading = pending[i];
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
    if (!postJson(INGEST_URL, body)) return;
    // Drop only what was sent; readings taken during the upload stay queued.
    portENTER_CRITICAL(&readingsLock);
    const int sent = min(count, readingCount);
    memmove(readings, readings + sent, sizeof(Reading) * (readingCount - sent));
    readingCount -= sent;
    portEXIT_CRITICAL(&readingsLock);
}

void checkSetupButton() {
    // A short BOOT press opens Bluetooth setup for five minutes.
    if (!setupButtonReleased.exchange(false)) return;
    console.println("[BUTTON] BOOT pressed.");
    if (!joiningWifi && credentialQueue && uxQueueMessagesWaiting(credentialQueue) == 0) {
        openWifiSetup(false);
        physicalSetupUntil = millis() + PROVISION_WINDOW_MS;
        console.println("[BLE] BOOT pressed: the owner's app may re-pair this board for five minutes.");
    }
}

// One-shot startup system check: sensors, indicators, buzzer and relay. Runs after the first
// sensor sample; the relay is only pulsed on when the sensors are safe and the owner wants it on.
void selfTestTask(void*) {
    while (!sampleCollected) vTaskDelay(pdMS_TO_TICKS(100));
    vTaskDelay(pdMS_TO_TICKS(1500));
    String failures;
    auto fail = [&](const char* item) {
        if (failures.length()) failures += ",";
        failures += item;
    };

    portENTER_CRITICAL(&diagnosticsLock);
    const Reading sample = sensorSnapshot;
    portEXIT_CRITICAL(&diagnosticsLock);
    if (!mlxPresent || !isfinite(sample.temp) || !isfinite(sample.rTemp)) fail("temperature_sensor");
    if (!sgpPresent) fail("tvoc_sensor");
    if (sample.mq135 < 50 || sample.mq135 > 4000) fail("gas_sensor_wiring");
    console.printf("[SELFTEST] Sensors: temperature=%s tvoc=%s gas_raw=%d.\n",
        mlxPresent ? "ok" : "missing", sgpPresent ? "ok" : "missing", sample.mq135);

    if (outputsValid) {
        console.println("[SELFTEST] LEDs and buzzer on for five seconds.");
        indicatorTest.store(true);
        vTaskDelay(pdMS_TO_TICKS(5000));
        indicatorTest.store(false);
    } else {
        fail("output_pins");
    }

    // Relay: the GPIO readback proves the pin drives the module input; feedback wiring (if
    // installed) proves the contacts moved. Without it, listen for the click.
    auto checkRelay = [&](int8_t mode, int expectedLevel, RelayContact expectedContact, const char* label) {
        relayTest.store(mode);
        vTaskDelay(pdMS_TO_TICKS(400));
        const bool levelOk = !relayReadbackEnabled ||
            gpio_get_level(static_cast<gpio_num_t>(EVWATCH_RELAY_PIN)) == expectedLevel;
        const bool contactOk = !relayFeedbackConfigured || confirmedContact(relayState.load()) == expectedContact;
        console.printf("[SELFTEST] Relay %s: pin %s, contact %s.\n", label, levelOk ? "ok" : "WRONG",
            relayFeedbackConfigured ? (contactOk ? "ok" : "WRONG") : "not wired (listen for the click)");
        if (!levelOk) fail(mode ? "relay_pin_on" : "relay_pin_off");
        if (!contactOk) fail(mode ? "relay_contact_on" : "relay_contact_off");
    };
    if (EVWATCH_RELAY_PIN < 0 || !outputsValid || !controlTaskRunning) {
        fail("relay_unavailable");
    } else {
        checkRelay(0, RELAY_OFF, RelayContact::Open, "off");
        if (userWantsOn.load() && canCharge(millis())) {
            checkRelay(1, RELAY_ON, RelayContact::Closed, "on (click)");
            checkRelay(0, RELAY_OFF, RelayContact::Open, "off again");
        } else {
            console.println("[SELFTEST] Relay on-pulse skipped: charging is off or sensors are not safe.");
        }
        relayTest.store(-1);
    }
    if (relayState.load() & RELAY_FAULT) fail("relay_fault");

    snprintf(selfTestResult, sizeof(selfTestResult), "%s", failures.length() ? failures.c_str() : "pass");
    selfTestDone.store(true);
    console.printf("[SELFTEST] %s: %s\n", failures.length() ? "FAILED" : "PASSED", selfTestResult);
    if (failures.length()) pendingLedPulses.fetch_add(6);
    vTaskDelete(nullptr);
}

// TLS needs ~40 KB of contiguous RAM per connection. The prebuilt framework keeps mbedTLS in
// internal RAM, which Bluetooth and Wi-Fi also need, so large TLS buffers go to PSRAM instead.
void* tlsCalloc(size_t count, size_t size) {
    if (count * size >= 1024) {
        void* external = heap_caps_calloc(count, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (external) return external;
    }
    return heap_caps_calloc(count, size, MALLOC_CAP_8BIT);
}

void tlsFree(void* pointer) {
    heap_caps_free(pointer);
}

void setup() {
    // Relay OFF before anything else: preset the OFF level, then make the pin an output, so the
    // relay can't click on during boot. Releases any level held from older firmware first.
    // (Arduino-ESP32 3.x ignores digitalWrite() before pinMode(), so this uses the IDF calls.)
    if (EVWATCH_RELAY_PIN >= 0) {
        const gpio_num_t relayPin = static_cast<gpio_num_t>(EVWATCH_RELAY_PIN);
        gpio_hold_dis(relayPin);
        gpio_set_level(relayPin, RELAY_OFF);
        gpio_set_direction(relayPin, GPIO_MODE_INPUT_OUTPUT);
    }
    if (ESP.getPsramSize() > 0) mbedtls_platform_set_calloc_free(tlsCalloc, tlsFree);
    outputsValid = validOutputs();
    if (outputsValid) {
        initOutput(EVWATCH_RELAY_PIN, RELAY_OFF);
        if (EVWATCH_RELAY_LEGACY_PIN >= 0) initOutput(EVWATCH_RELAY_LEGACY_PIN, RELAY_OFF);
        holdRelayOff(EVWATCH_RELAY_PIN);
        if (EVWATCH_RELAY_LEGACY_PIN >= 0) holdRelayOff(EVWATCH_RELAY_LEGACY_PIN);
        {
            Preferences relayPrefs;
            if (relayPrefs.begin("evwatch", true)) {
                relayOpenDrain.store(relayPrefs.getBool("relay_od", false));
                relayPrefs.end();
            }
        }
        applyRelayDriveMode();
        initOutput(EVWATCH_BUZZER_PIN, LOW);
        initOutput(EVWATCH_GREEN_PIN, LOW);
        initOutput(EVWATCH_YELLOW_PIN, LOW);
        initOutput(EVWATCH_RED_PIN, LOW);
        relayFeedbackConfigured = initRelayFeedback();
        controlTaskRunning = xTaskCreate(chargingTask, "charge-output", 3072, nullptr, 3, nullptr) == pdPASS;
    }
    Serial.begin(115200);
    usbSerial.setTxTimeoutMs(0);
    usbSerial.begin();
    console.printf("\n[BOOT] EVWatch, reset reason=%d, relay GPIO=%d (%s), legacy cutoff GPIO=%d\n",
        static_cast<int>(esp_reset_reason()), EVWATCH_RELAY_PIN,
        EVWATCH_RELAY_ACTIVE_HIGH ? "active-high" : "active-low", EVWATCH_RELAY_LEGACY_PIN);
    console.printf("[BOOT] PSRAM %u KB%s\n", static_cast<unsigned>(ESP.getPsramSize() / 1024),
        ESP.getPsramSize() ? " (TLS buffers use PSRAM)" : " (none: TLS uses internal RAM)");
    console.println("[SERIAL] Commands: green (on), off, yellow, red, auto, relay test, relay debug, relay drive od|pp, log all|sensors, ota recover, gas relearn, reset saved.");
    if (!relayFeedbackConfigured) {
        console.println("[RELAY] No contact feedback wiring. ON allowed; contact shown as commanded (not verified).");
    }
    if (!outputsValid || !controlTaskRunning) console.println("[CHARGE] Output controller disabled.");
    if (!ROOT_CA[0]) console.println("[HTTPS] Configure EVWATCH_ROOT_CA to enable uploads and control.");

    // Preserve registered EVWatch IDs across firmware upgrades, pairing resets and Wi-Fi changes.
    uint64_t mac = ESP.getEfuseMac();
    char name[24];
    snprintf(name, sizeof(name), "EVWatch-%02X%02X%02X",
        static_cast<uint8_t>(mac >> 24), static_cast<uint8_t>(mac >> 32), static_cast<uint8_t>(mac >> 40));
    deviceName = name;
    newControlSession();
    cloud.begin(ROOT_CA, INGEST_URL);
    credentialQueue = xQueueCreate(1, sizeof(Credentials));
    pinMode(PIN_RESET_BTN, INPUT_PULLUP);
    console.printf("[I2C] Starting SDA=%d SCL=%d\n", PIN_SDA, PIN_SCL);
    i2cReady = Wire.begin(PIN_SDA, PIN_SCL);
    if (i2cReady) {
        Wire.setTimeOut(50);
        console.println("[I2C] Initializing MLX90614...");
        mlxPresent.store(mlx.begin());
        nextMlxRetry = millis() + MLX_RETRY_MS;
        console.printf("[I2C] MLX90614 %s\n", mlxPresent ? "OK" : "FAILED");
        console.println("[I2C] Initializing SGP30...");
        sgpPresent = sgp.begin();
        if (sgpPresent) {
            sgpInitializedAt = millis();
            lastIaq = sgpInitializedAt;
            sgpWarmingUp = true;
            console.println("[I2C] SGP30 warming up. TVOC unavailable until the 16-second mark.");
        }
        console.printf("[I2C] SGP30 %s\n", sgpPresent ? "OK" : "FAILED");
    } else {
        console.println("[I2C] Wire.begin failed.");
    }
    analogReadResolution(12);

    const bool storageReady = prefs.begin("evwatch", false);
    if (!storageReady) console.println("[NVS] Could not open saved settings.");
    if (storageReady) {
        userWantsOn.store(prefs.getBool("relay_want", true));
        localStop.store(!userWantsOn.load());
        appliedCommand.store(prefs.getUInt("cmd_id", 0));
        console.printf("[CHARGE] Saved setting: %s (sensors decide when it is safe).\n",
            userWantsOn.load() ? "On" : "Off");
    }
    if (storageReady) {
        const float savedBaseline = prefs.getFloat("mq_base", NAN);
        if (isfinite(savedBaseline) && savedBaseline >= 1 && savedBaseline < 4000) {
            mq135Baseline = mq135SavedBaseline = savedBaseline;
            console.printf("[MQ135] Saved clean-air baseline %.0f raw; gas checks start after warm-up.\n", savedBaseline);
        } else {
            console.println("[MQ135] No baseline yet; it is learned in clean air after warm-up.");
        }
    }
    const bool wifiResetDone = storageReady && prefs.getBool("wifi_reset_v1", false);
    if (wifiResetDone) {
        struct { char ssid[33], password[65], key[65]; } saved{};
        if (prefs.getBytesLength("wifi_profiles") == sizeof(profiles) &&
            prefs.getBytes("wifi_profiles", &profiles, sizeof(profiles)) == sizeof(profiles) &&
            profiles.count > 0 && profiles.count <= MAX_WIFI_PROFILES &&
            profiles.key[64] == 0 && validKey(profiles.key)) {
            wifiSsid = profiles.entries[0].ssid;
            wifiPassword = profiles.entries[0].password;
            deviceKey = profiles.key;
        } else if (prefs.getBytesLength("wifi_v2") == sizeof(saved) &&
            prefs.getBytes("wifi_v2", &saved, sizeof(saved)) == sizeof(saved) &&
            saved.ssid[sizeof(saved.ssid) - 1] == 0 && saved.password[sizeof(saved.password) - 1] == 0 &&
            saved.key[sizeof(saved.key) - 1] == 0) {
            wifiSsid = saved.ssid;
            wifiPassword = saved.password;
            deviceKey = saved.key;
        } else {
            wifiSsid = prefs.getString("ssid", "");
            wifiPassword = prefs.getString("pass", "");
            deviceKey = prefs.getString("key", "");
        }
    } else if (storageReady) {
        const bool clearedSsid = !prefs.isKey("ssid") || prefs.remove("ssid");
        const bool clearedPassword = !prefs.isKey("pass") || prefs.remove("pass");
        if (clearedSsid && clearedPassword && prefs.putBool("wifi_reset_v1", true)) {
            console.println("[WIFI] Old Wi-Fi settings cleared. Reconnect through Bluetooth.");
        } else {
            console.println("[NVS] Could not finish Wi-Fi reset. Starting without saved Wi-Fi.");
        }
    }
    if (wifiResetDone && !validKey(deviceKey.c_str())) {
        const String savedKey = prefs.getString("pairing_key", "");
        if (validKey(savedKey.c_str())) deviceKey = savedKey;
    }
    if (!wifiSsid.isEmpty() && validKey(deviceKey.c_str())) {
        if (prefs.getBytesLength("wifi_profiles") != sizeof(profiles) || !profiles.count ||
            profiles.count > MAX_WIFI_PROFILES || profiles.key[64] != 0 || !validKey(profiles.key)) {
            profiles = {};
            profiles.count = 1;
            wifiSsid.toCharArray(profiles.entries[0].ssid, sizeof(profiles.entries[0].ssid));
            wifiPassword.toCharArray(profiles.entries[0].password, sizeof(profiles.entries[0].password));
            deviceKey.toCharArray(profiles.key, sizeof(profiles.key));
        }
    } else {
        profiles = {};
    }
    // EVWatch stores Wi-Fi credentials in Preferences after BLE provisioning succeeds.
    WiFi.persistent(false);
    WiFi.onEvent([](arduino_event_id_t event, arduino_event_info_t info) {
        if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) wifiIpGeneration.fetch_add(1);
        if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED) {
            wifiAssociated.store(true);
            joinAssociated.store(true);
        }
        if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
            wifiDisconnectReason.store(info.wifi_sta_disconnected.reason);
            joinFailureReason.store(info.wifi_sta_disconnected.reason);
            joinFailureCount.fetch_add(1);
        }
    });
    WiFi.mode(WIFI_STA);
    if (!wifiSsid.isEmpty() && validKey(deviceKey.c_str())) {
        console.println("[WIFI] Connecting with saved settings (20-second timeout).");
        selectWifiProfile(0);
        provisioningHeartbeatPending = true;
        provisioning.store(false);
    } else {
        wifiSsid = "";
        WiFi.setAutoReconnect(false);
        console.println("[WIFI] No usable saved settings. Bluetooth will wait for credentials.");
        openWifiSetup(true);
    }
    nextSample = millis();
    nextControlPoll = millis();
    nextTelemetryUpload = millis();
    if (xTaskCreate(sensorTask, "sensors", 6144, nullptr, 2, nullptr) != pdPASS) {
        console.println("[SENS] Could not start the 1 Hz sensor task.");
    }
    if (xTaskCreate(selfTestTask, "self-test", 4096, nullptr, 1, nullptr) != pdPASS) {
        console.println("[SELFTEST] Could not start the system check.");
    }
    if (xTaskCreate(diagnosticsTask, "diagnostics", 4096, nullptr, 1, nullptr) != pdPASS) {
        console.println("[STATUS] Could not start the diagnostics task.");
    }
}

void serviceClockSync(uint32_t now) {
    static bool wasConnected = false;
    static bool wasClockReady = false;
    static uint32_t nextAttempt = 0;

    if (WiFi.status() != WL_CONNECTED) {
        wasConnected = false;
        return;
    }

    const bool clockReady = time(nullptr) > 1700000000;
    if (!wasConnected || (!clockReady && (wasClockReady || due(now, nextAttempt)))) {
        if (!wasConnected) console.printf("[WIFI] Connected with IP %s.\n", WiFi.localIP().toString().c_str());
        console.println(wasConnected ? "[CLOCK] Clock unsynced; retrying NTP." : "[CLOCK] Starting NTP after Wi-Fi connected.");
        configTime(0, 0, "ntp-01.jeffgeerling.com", "pool.ntp.org", "time.google.com");
        nextAttempt = now + 15000;
    }
    wasConnected = true;
    if (clockReady && !wasClockReady) {
        console.println("[CLOCK] Synced. HTTPS requests enabled.");
    }
    wasClockReady = clockReady;
}

void loop() {
    const int disconnectReason = wifiDisconnectReason.exchange(-1);
    if (disconnectReason >= 0) {
        console.printf("[WIFI] Station disconnected, reason=%d, status=%d.\n",
            disconnectReason, static_cast<int>(WiFi.status()));
    }
    if (wifiAssociated.exchange(false)) console.println("[WIFI] Associated with access point; waiting for IP.");

    uint32_t now = millis();
    checkSetupButton();
    readSerialCommands();
    processProvisioning(now);
    serviceMaintenance(millis());
    serviceClockSync(millis());

    now = millis();
    const uint8_t state = relayState.load();
    const uint32_t deadline = leaseUntil.load();
    const bool outputOff = !(state & RELAY_COMMANDED_ON);
    static uint8_t previousRelayLog = UINT8_MAX;
    if (previousRelayLog != state) {
        previousRelayLog = state;
        const RelayContact contact = confirmedContact(state);
        console.printf("[RELAY] command=%s contact=%s fault=%d\n", outputOff ? "off" : "on",
            contact == RelayContact::Open ? "open" : (contact == RelayContact::Closed ? "closed" : "unknown"),
            (state & RELAY_FAULT) != 0);
    }
    if (cloud.service(deviceName.c_str(), deviceKey.c_str(),
            WiFi.status() == WL_CONNECTED && !provisioning.load(),
            confirmedContact(state) == RelayContact::Open && !(state & RELAY_FAULT),
            outputOff, !deadline || due(now, deadline),
            outputsValid && controlTaskRunning && outputOff && !(state & RELAY_FAULT),
            maintenanceActive.load())) newControlSession();

    // Sensors are read by sensorTask at 1 Hz; publish each new sample over Bluetooth here.
    if (sampleReady.exchange(false)) publishBleTelemetry();

    if (!maintenanceActive.load() && !provisioning.load() && !joiningWifi && profiles.count) {
        if (WiFi.status() == WL_CONNECTED) {
            hadWifiConnection = true;
            wifiOfflineSince = millis();
            wifiProfilesTried = 0;
            if (automaticSetup) {
                automaticSetup = false;
                bleDeadline = millis() + 60000;
            }
            if (renewControlSession.load()) newControlSession();
            if (due(millis(), nextControlPoll) || relayState.load() != lastHeartbeatRelayState) {
                nextControlPoll = millis() + CONTROL_POLL_MS;
                pollCharging();
            }
            // Avoid a second connection attempt when the heartbeat can't reach the same host.
            if (lastHeartbeat.code != HTTPC_ERROR_CONNECTION_REFUSED && due(millis(), nextTelemetryUpload)) {
                nextTelemetryUpload = millis() + TELEMETRY_UPLOAD_MS;
                uploadReadings();
            }
        } else {
            directHeartbeatSeen = false;
            if (!wifiScanning && hadWifiConnection) {
                selectWifiProfile(wifiProfileIndex);
            } else if (!wifiScanning && millis() - wifiOfflineSince >= WIFI_RECOVERY_MS) {
                if (wifiProfilesTried >= profiles.count) {
                    wifiProfilesTried = 0;
                    if (!automaticSetup && !bleDeadline) openWifiSetup(true);
                }
                selectWifiProfile((wifiProfileIndex + 1) % profiles.count);
            }
        }
    }

    if (!maintenanceActive.load()) {
        constexpr uint32_t directHeartbeatFreshMs = 10000;
        const bool needsFallback = WiFi.status() != WL_CONNECTED || !directHeartbeatSeen ||
            millis() - lastDirectHeartbeat >= directHeartbeatFreshMs;
        bluetoothFallback.store(needsFallback);
        if (needsFallback && !bleRunning) {
            startBle();
            publishBleTelemetry();
            console.println("[BLE] Direct heartbeat unavailable. Bluetooth telemetry available.");
        } else if (!needsFallback && bleRunning && !automaticSetup && !bleDeadline &&
            !joiningWifi && !wifiScanning && NimBLEDevice::getServer()->getConnectedCount() == 0) {
            stopBle();
            console.println("[BLE] Direct heartbeat restored. Bluetooth telemetry on standby.");
        }
    }

    setupWindowOpen.store(bleRunning && (automaticSetup || bleDeadline != 0));
    if (chargeSettingDirty.exchange(false)) {
        prefs.putBool("relay_want", userWantsOn.load());
        prefs.putUInt("cmd_id", appliedCommand.load());
    }

    // While in fallback, a paired board accepts Add Wi-Fi without a BOOT press. Every such write
    // must carry an owner ticket signed with the pairing key (checked in processProvisioning).
    if (bleRunning && bluetoothFallback.load() && validKey(deviceKey.c_str()) && !joiningWifi &&
        credentialQueue && uxQueueMessagesWaiting(credentialQueue) == 0 && !acceptCredentials.load()) {
        acceptCredentials.store(true);
        console.println("[BLE] Fallback: Add Wi-Fi from the owner's app is available.");
    }

    delay(20);
}
