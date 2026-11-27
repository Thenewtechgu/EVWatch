package com.example

import com.example.data.parseSensorSnapshot
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SensorSnapshotTest {
    @Test
    fun completeSnapshotPreservesEveryValueAndItsSampleTime() {
        val snapshot = checkNotNull(parseSensorSnapshot(JSONObject(
            """{"sampleEpochSec":1760000000,"sensorSnapshot":{"r_temp":22.5,"temp":31.4,"mq135":725,"tvocs":0}}"""
        )))

        assertEquals(22.5, snapshot.ambientTemperature)
        assertEquals(31.4, snapshot.batteryTemperature)
        assertEquals(725, snapshot.mq135Raw)
        assertEquals(0, snapshot.tvocPpb)
        assertEquals(1760000000L, snapshot.sampleEpochSec)
        assertFalse(snapshot.isStaleAt(1760000024L))
    }

    @Test
    fun partialSnapshotLeavesMissingTemperaturesUnavailable() {
        val snapshot = checkNotNull(parseSensorSnapshot(JSONObject(
            """{"sampleEpochSec":1760000000,"sensorSnapshot":{"r_temp":null,"mq135":812,"tvocs":37}}"""
        )))

        assertNull(snapshot.ambientTemperature)
        assertNull(snapshot.batteryTemperature)
        assertEquals(812, snapshot.mq135Raw)
        assertEquals(37, snapshot.tvocPpb)
    }

    @Test
    fun repeatedOrOfflineSnapshotAgesFromSampleTime() {
        val response = JSONObject(
            """{"session":null,"sampleEpochSec":1760000000,"sensorSnapshot":{"mq135":725}}"""
        )
        assertTrue(checkNotNull(parseSensorSnapshot(response)).isStaleAt(1760000025L))
        assertTrue(checkNotNull(parseSensorSnapshot(response)).isStaleAt(1760000030L))

        val unknownTime = JSONObject("""{"sensorSnapshot":{"mq135":725}}""")
        assertTrue(checkNotNull(parseSensorSnapshot(unknownTime)).isStaleAt(1760000000L))
        assertNull(parseSensorSnapshot(JSONObject("""{"sensorSnapshot":null}""")))
    }
}
