package com.example

import com.example.model.ChargingStatus
import com.example.model.toDeviceConnection
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceConnectionTest {
    @Test
    fun freshSessionIsOnlineWithoutTelemetryOrChargingReadiness() {
        val status = ChargingStatus(session = "esp32-session", reportedOn = false, ready = false, requestedOn = false)

        assertTrue(status.toDeviceConnection(1_000L).isOnline)
    }

    @Test
    fun successfulResponseWithoutFreshSessionIsOffline() {
        val status = ChargingStatus(session = null, reportedOn = null, ready = false, requestedOn = false)

        assertFalse(status.toDeviceConnection(1_000L).isOnline)
    }

    @Test
    fun lastVerifiedConnectionExpiresWithoutAnotherSuccessfulResponse() {
        val status = ChargingStatus(session = "esp32-session", reportedOn = false, ready = true, requestedOn = false)
        val connection = status.toDeviceConnection(1_000L)

        assertTrue(connection.isFreshAt(15_999L))
        assertFalse(connection.isFreshAt(16_000L))
    }
}
