#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <atomic>
#include <Preferences.h>
#include <freertos/queue.h>
#include "CloudLogBuffer.h"

#ifndef EVWATCH_FIRMWARE_VERSION
#define EVWATCH_FIRMWARE_VERSION 1
#endif

class CloudMaintenance {
public:
    static constexpr uint32_t installedVersion = EVWATCH_FIRMWARE_VERSION;
    CloudMaintenance(Print& log, CloudLogBuffer& buffer) : log(log), buffer(buffer) {}

    void begin(const char* rootCa, const char* apiUrl);
    bool service(const char* deviceId, const char* key, bool connected,
                 bool relayOpen, bool outputOff, bool idle, bool bootHealthy, bool lanUpdating);
    bool inhibitsCharging() const { return gate.load() != Idle; }
    bool installing() const { const auto value = gate.load(); return value == Requested || value == Granted; }
    bool acknowledgeRecovery(bool relayOpen);

private:
    enum Gate : uint8_t { Idle, Requested, Granted, Locked };
    enum Result : uint8_t { Normal, Downloading, Failed, Staged, Installed, RolledBack, Rejected, PendingValidation };
    struct Journal { uint32_t target = 0; Result result = Normal; uint8_t locked = 0; };
    struct Identity { char id[32]; char key[65]; };
    struct Offer { uint32_t version; size_t size; uint8_t hash[32]; String url; };

    static void task(void* instance);
    static const char* resultName(Result result);
    void run();
    bool post(const char* action, const Identity& device, JsonDocument& payload, JsonDocument* response = nullptr);
    void sendLogs(const Identity& device);
    void checkFirmware(const Identity& device);
    bool validateOffer(JsonObjectConst update, const Identity& device, Offer& offer);
    bool download(const Offer& offer);
    void finishBoot(bool healthy);
    bool saveResult(Result result, uint32_t target, bool locked);
    Journal loadJournal();

    Print& log;
    CloudLogBuffer& buffer;
    const char* rootCa = nullptr;
    const char* apiUrl = nullptr;
    QueueHandle_t identities = nullptr;
    Identity lastIdentity{};
    Preferences journalStore;
    SemaphoreHandle_t journalMutex = nullptr;
    std::atomic<Gate> gate{Idle};
    std::atomic<bool> safeInstall{false};
    std::atomic<bool> bootHealth{false}, cloudConnected{false};
    std::atomic<bool> contactOpen{false}, commandedOn{false};
    std::atomic<uint32_t> pendingBootSince{0};
    bool pendingVerify = false;
    bool rollbackConfigured = false;
};
