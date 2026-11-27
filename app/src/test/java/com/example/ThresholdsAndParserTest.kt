package com.example

import com.example.config.BleConfig
import com.example.config.ThresholdsConfig
import com.example.data.SupabaseRestClient
import com.example.model.Reading
import com.example.model.SafetyLevel
import com.example.model.TimeRange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThresholdsAndParserTest {

    @Test
    fun thresholdsEvaluateCorrectly() {
        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateMq135(749.0))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateMq135(750.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateMq135(1001.0))

        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateTvoc(1500.0))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateTvoc(1501.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateTvoc(3001.0))

        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateTemperature(40.0))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateTemperature(40.1))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateTemperature(50.1))

        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateStatus(1))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateStatus(2))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateStatus(3))
    }

    @Test
    fun isoTimestampParsingAndLocalAggregationWork() {
        assertEquals(1764144000L, SupabaseRestClient.parseIsoTimestampToEpochSec("2025-11-26T08:00:00Z"))
        assertEquals(1764144000L, SupabaseRestClient.parseIsoTimestampToEpochSec("2025-11-26T08:00:00.123456+00:00"))
        assertEquals(1764144000L, SupabaseRestClient.parseIsoTimestampToEpochSec("2025-11-26T15:00:00+07:00"))

        val rows = listOf(
            Reading(
                tsEpochSec = 1764144010L,
                rTemp = 26.0,
                temp = 31.0,
                mq135 = 200.0,
                tvocs = 120.0,
                status = 1,
                voltage = 48.0,
                current = 10.0,
                healthPercent = 96.0
            ),
            Reading(
                tsEpochSec = 1764144020L,
                rTemp = 28.0,
                temp = 33.0,
                mq135 = 800.0,
                tvocs = 1800.0,
                status = 2,
                voltage = 50.0,
                current = 14.0,
                healthPercent = 92.0
            )
        )

        val daily = SupabaseRestClient.computeChartSeries(
            readings = rows,
            range = TimeRange.DAY,
            nowSec = 1764144030L
        )
        assertEquals(1, daily.size)
        assertEquals(32.0, daily[0].temp, 0.01)
        assertEquals(500.0, daily[0].mq135, 0.01)
        assertEquals(2, daily[0].status)
        assertEquals(49.0, daily[0].voltage ?: 0.0, 0.01)
        assertEquals(12.0, daily[0].current ?: 0.0, 0.01)
        assertEquals(94.0, daily[0].healthPercent ?: 0.0, 0.01)
    }

    @Test
    fun electricalThresholdsAndProgressNormalizeCorrectly() {
        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateVoltage(48.5))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateVoltage(41.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateVoltage(38.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateVoltage(57.5))

        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateCurrent(12.0))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateCurrent(-28.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateCurrent(36.0))

        assertEquals(SafetyLevel.GREEN, ThresholdsConfig.evaluateHealth(92.0))
        assertEquals(SafetyLevel.YELLOW, ThresholdsConfig.evaluateHealth(75.0))
        assertEquals(SafetyLevel.RED, ThresholdsConfig.evaluateHealth(55.0))

        assertEquals(0f, ThresholdsConfig.voltageProgress(null), 0.001f)
        assertEquals(0.8f, ThresholdsConfig.voltageProgress(48.0), 0.001f)
        assertEquals(1f, ThresholdsConfig.voltageProgress(75.0), 0.001f)

        assertEquals(0f, ThresholdsConfig.currentProgress(null), 0.001f)
        assertEquals(0.5f, ThresholdsConfig.currentProgress(-20.0), 0.001f)

        assertEquals(0f, ThresholdsConfig.healthProgress(null), 0.001f)
        assertEquals(0.94f, ThresholdsConfig.healthProgress(94.0), 0.001f)
        assertEquals(1f, ThresholdsConfig.healthProgress(120.0), 0.001f)
    }

    @Test
    fun bleScanFilterMatchesEvWatchPrefixCaseInsensitive() {
        assertTrue(BleConfig.isEvWatchDeviceName("EVWatch-A1B2C3"))
        assertTrue(BleConfig.isEvWatchDeviceName("evwatch-010203"))
        assertTrue(BleConfig.isEvWatchDeviceName("  EVWatch "))
        assertFalse(BleConfig.isEvWatchDeviceName(null))
        assertFalse(BleConfig.isEvWatchDeviceName(""))
        assertFalse(BleConfig.isEvWatchDeviceName("Galaxy Watch6"))
        assertFalse(BleConfig.isEvWatchDeviceName("JBL Flip 6"))
    }
}
