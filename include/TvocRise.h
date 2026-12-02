#pragma once

#include <stdint.h>

// Trips when a valid SGP30 reading is above 3000 ppb AND rose faster than 1000 ppb/s since the
// previous valid reading (gaps over 15 s, warm-up and failed reads reset the comparison).
class TvocRise {
public:
    static constexpr uint16_t LIMIT_PPB = 3000;
    static constexpr int32_t LIMIT_PPB_PER_S = 1000;

    bool sample(uint16_t ppb, uint32_t now) {
        const uint32_t elapsed = now - previousAt;
        const int32_t rise = static_cast<int32_t>(ppb) - previousPpb;
        lastValid = hasPrevious && elapsed > 0 && elapsed <= 15000;
        lastRise = lastValid ? rise : 0;
        lastElapsedMs = lastValid ? elapsed : 0;
        // ppb per second, rounded toward zero: rise * 1000 / elapsed ms.
        lastRatePerS = lastValid ? static_cast<int32_t>(static_cast<int64_t>(rise) * 1000 / elapsed) : 0;
        const bool rapidRise = lastValid && ppb > LIMIT_PPB && rise > 0 &&
            static_cast<int64_t>(rise) * 1000 > static_cast<int64_t>(LIMIT_PPB_PER_S) * elapsed;
        previousAt = now;
        previousPpb = ppb;
        hasPrevious = true;
        return rapidRise;
    }

    void reset() {
        hasPrevious = false;
        lastValid = false;
    }

    // Last calculation, for the Serial debug line.
    bool lastValid = false;
    int32_t lastRise = 0;
    uint32_t lastElapsedMs = 0;
    int32_t lastRatePerS = 0;

private:
    uint32_t previousAt = 0;
    uint16_t previousPpb = 0;
    bool hasPrevious = false;
};
