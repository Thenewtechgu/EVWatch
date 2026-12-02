#include "TvocRise.h"
#include "RelayFeedback.h"

#include <assert.h>

int main() {
    assert(decodeRelayContact(false, false) == RelayContact::Unknown);
    assert(decodeRelayContact(true, true) == RelayContact::Unknown);
    assert(decodeRelayContact(true, false) == RelayContact::Closed);
    assert(decodeRelayContact(false, true) == RelayContact::Open);

    RelayFeedback relay(0);
    relay.sample(RelayContact::Open, false, 0);
    assert(relay.contact == RelayContact::Unknown);
    relay.sample(RelayContact::Open, false, 50);
    assert(relay.contact == RelayContact::Open);
    relay.expect(true, 60);
    relay.sample(RelayContact::Closed, true, 80);
    relay.sample(RelayContact::Closed, true, 130);
    assert(relay.contact == RelayContact::Closed && !relay.fault);
    relay.expect(false, 200);
    relay.sample(RelayContact::Open, false, 220);
    relay.sample(RelayContact::Open, false, 270);
    assert(relay.contact == RelayContact::Open && !relay.fault);

    relay.sample(RelayContact::Unknown, false, 280);
    assert(relay.contact == RelayContact::Unknown && !relay.fault);
    relay.sample(RelayContact::Unknown, false, 770);
    assert(relay.contact == RelayContact::Unknown && relay.fault);

    RelayFeedback stuck(0);
    stuck.sample(RelayContact::Closed, false, 0);
    stuck.sample(RelayContact::Closed, false, 50);
    stuck.sample(RelayContact::Closed, false, 500);
    assert(stuck.contact == RelayContact::Closed && stuck.fault);
    stuck.sample(RelayContact::Open, false, 510);
    stuck.sample(RelayContact::Open, false, 560);
    assert(stuck.contact == RelayContact::Open && stuck.fault);

    RelayFeedback failedStart(0);
    failedStart.sample(RelayContact::Open, false, 0);
    failedStart.sample(RelayContact::Open, false, 50);
    failedStart.expect(true, 60);
    failedStart.sample(RelayContact::Open, true, 560);
    assert(failedStart.contact == RelayContact::Open && failedStart.fault);

    const uint32_t deadline = relayLeaseDeadline(100, 700, 15000);
    assert(deadline == 15100);
    assert(relayLeaseActive(15099, deadline));
    assert(!relayLeaseActive(15100, deadline));
    assert(!relayLeaseActive(100, 0));
    assert(relayLeaseDeadline(100, 15100, 15000) == 0);
    assert(relayLeaseDeadline(100, 101, 15001) == 0);
    assert(relayLeaseDeadline(UINT32_MAX - 499, 1, 1000) == 500);

    TvocRise rise;
    assert(!rise.sample(100, 0));
    assert(!rise.sample(1100, 1000)); // Exactly 1000 ppb/s is below the strict trigger.
    assert(rise.sample(2101, 2000));
    assert(!rise.sample(1000, 3000)); // Falling.
    assert(!rise.sample(3000, 5000)); // A delayed sample uses actual elapsed time.
    rise.reset();
    assert(!rise.sample(50, 6000));
    assert(!rise.sample(300, 6100));
    assert(rise.sample(501, 6200));
    assert(!rise.sample(65535, 23000)); // Stale previous sample.
    rise.reset();
    assert(!rise.sample(20, UINT32_MAX - 49));
    assert(rise.sample(400, 50)); // Millisecond rollover.
}
