#pragma once

// Bootstraps time with a nonce-bound proof on networks that block NTP.
// Returns a diagnostic on failure and nullptr on success.
const char* syncCloudClock(const char* rootCa, const char* apiUrl, const char* deviceId, const char* deviceKey);
