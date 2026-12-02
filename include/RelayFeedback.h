#pragma once

#include <stdint.h>

enum class RelayContact : uint8_t { Unknown, Open, Closed };

inline RelayContact decodeRelayContact(bool closedLow, bool openLow) {
    if (closedLow == openLow) return RelayContact::Unknown;
    return closedLow ? RelayContact::Closed : RelayContact::Open;
}

inline bool relayLeaseActive(uint32_t now, uint32_t deadline) {
    return deadline != 0 && static_cast<int32_t>(deadline - now) > 0;
}

inline uint32_t relayLeaseDeadline(uint32_t requestedAt, uint32_t now, uint32_t duration) {
    const uint32_t deadline = requestedAt + duration;
    return duration > 0 && duration <= 15000 && relayLeaseActive(now, deadline) ? deadline : 0;
}

class RelayFeedback {
public:
    explicit RelayFeedback(uint32_t now) : lastMatchAt(now), candidateSince(now) {}

    void expect(bool commandedOn, uint32_t now) {
        if (commandedOn != expectedOn) {
            expectedOn = commandedOn;
            lastMatchAt = now;
        }
    }

    void sample(RelayContact raw, bool commandedOn, uint32_t now) {
        if (raw != candidate) {
            candidate = raw;
            candidateSince = now;
        }
        contact = now - candidateSince >= 50 ? candidate : RelayContact::Unknown;

        expect(commandedOn, now);
        const RelayContact expected = commandedOn ? RelayContact::Closed : RelayContact::Open;
        if (contact == expected) lastMatchAt = now;
        else if (now - lastMatchAt >= 500) fault = true;
    }

    RelayContact contact = RelayContact::Unknown;
    bool fault = false;

private:
    uint32_t lastMatchAt;
    uint32_t candidateSince;
    RelayContact candidate = RelayContact::Unknown;
    bool expectedOn = false;
};
