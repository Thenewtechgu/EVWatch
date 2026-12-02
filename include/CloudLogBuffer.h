#pragma once

#include <Arduino.h>

class CloudLogBuffer {
public:
    void capture(const uint8_t* bytes, size_t length) {
        portENTER_CRITICAL(&lock);
        const size_t accepted = min(length, sizeof(data) - used);
        for (size_t i = 0; i < accepted; ++i) data[(head + used + i) % sizeof(data)] = bytes[i];
        used += accepted;
        dropped += length - accepted;
        portEXIT_CRITICAL(&lock);
    }

    struct Batch { size_t length; uint32_t dropped; };
    Batch peek(char* out, size_t capacity) {
        portENTER_CRITICAL(&lock);
        const Batch batch{min(used, capacity), dropped};
        for (size_t i = 0; i < batch.length; ++i) out[i] = data[(head + i) % sizeof(data)];
        portEXIT_CRITICAL(&lock);
        return batch;
    }

    void acknowledge(Batch batch) {
        portENTER_CRITICAL(&lock);
        head = (head + batch.length) % sizeof(data);
        used -= batch.length;
        dropped -= batch.dropped;
        portEXIT_CRITICAL(&lock);
    }

    // Called by the worker before changing device credentials. No pending batch survives re-pairing.
    void clear() {
        portENTER_CRITICAL(&lock);
        head = used = dropped = 0;
        portEXIT_CRITICAL(&lock);
    }

private:
    portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
    char data[16384];
    size_t head = 0, used = 0;
    uint32_t dropped = 0;
};
