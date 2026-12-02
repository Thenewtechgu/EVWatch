#pragma once

// Copy to EvWatchConfig.h and configure the outputs for your exact board.
// Leave any unused output at -1. Use a verified root CA PEM for the Supabase endpoint.
#define EVWATCH_RELAY_PIN 13
// Relay input polarity, the ONLY place it is set. 1 = active-high: IN HIGH (3.3 V) energizes the
// relay, LOW releases it. Verified on the bench 2026-12-02 (module VCC->5V, GND->GND, IN->GPIO13).
#define EVWATCH_RELAY_ACTIVE_HIGH 1
// The relay moved from GPIO16 to GPIO13 (confirmed by the owner on 2026-12-02), so the old
// pin is no longer driven or checked. Its readback reported LOW and latched a false relay fault.
#define EVWATCH_RELAY_LEGACY_PIN -1
// Select two free GPIOs only after installing isolated complementary contact feedback.
#define EVWATCH_RELAY_FEEDBACK_CLOSED_PIN -1
#define EVWATCH_RELAY_FEEDBACK_OPEN_PIN -1
#define EVWATCH_BUZZER_PIN 5
#define EVWATCH_GREEN_PIN 6
#define EVWATCH_YELLOW_PIN 7
#define EVWATCH_RED_PIN 15
// Google Trust Services Root R4, verified against the Supabase endpoint.
#define EVWATCH_ROOT_CA \
    "-----BEGIN CERTIFICATE-----\n" \
    "MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD\n" \
    "VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG\n" \
    "A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw\n" \
    "WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz\n" \
    "IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi\n" \
    "AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi\n" \
    "QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR\n" \
    "HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW\n" \
    "BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D\n" \
    "9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8\n" \
    "p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD\n" \
    "-----END CERTIFICATE-----\n"
