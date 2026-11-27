package com.example.config

import com.example.model.SafetyLevel

/**
 * Single centralized configuration for all BatterySafe safety thresholds
 * and BLE GATT placeholder UUIDs. Adjust values here without touching UI code.
 */
object ThresholdsConfig {
    // MQ135 gas index thresholds
    const val MQ135_YELLOW = 750.0
    const val MQ135_RED = 1000.0

    // TVOC thresholds (ppb)
    const val TVOC_YELLOW = 1500.0
    const val TVOC_RED = 3000.0

    // Temperature thresholds (°C) for both battery surface (temp) and room (r_temp)
    const val TEMP_YELLOW = 40.0
    const val TEMP_RED = 50.0

    // Electrical telemetry scales and thresholds (48V nominal e-bike Li-ion pack defaults)
    const val BATTERY_VOLTAGE_MAX = 60.0
    const val VOLTAGE_LOW_WARN = 42.0
    const val VOLTAGE_LOW_RED = 39.0
    const val VOLTAGE_HIGH_RED = 56.0

    const val BATTERY_CURRENT_MAX = 40.0
    const val CURRENT_HIGH_WARN = 25.0
    const val CURRENT_HIGH_RED = 35.0

    const val BATTERY_HEALTH_WARN = 80.0
    const val BATTERY_HEALTH_RED = 60.0

    // Consider device offline if no reading arrived within this window
    const val OFFLINE_TIMEOUT_SECONDS = 60L

    fun evaluateMq135(value: Double): SafetyLevel = when {
        value > MQ135_RED -> SafetyLevel.RED
        value >= MQ135_YELLOW -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }

    fun evaluateTvoc(value: Double): SafetyLevel = when {
        value > TVOC_RED -> SafetyLevel.RED
        value > TVOC_YELLOW -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }

    fun evaluateTemperature(value: Double): SafetyLevel = when {
        value > TEMP_RED -> SafetyLevel.RED
        value > TEMP_YELLOW -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }

    fun evaluateVoltage(value: Double): SafetyLevel = when {
        value < VOLTAGE_LOW_RED || value > VOLTAGE_HIGH_RED -> SafetyLevel.RED
        value < VOLTAGE_LOW_WARN -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }

    fun evaluateCurrent(value: Double): SafetyLevel {
        val absCurrent = kotlin.math.abs(value)
        return when {
            absCurrent > CURRENT_HIGH_RED -> SafetyLevel.RED
            absCurrent > CURRENT_HIGH_WARN -> SafetyLevel.YELLOW
            else -> SafetyLevel.GREEN
        }
    }

    fun evaluateHealth(value: Double): SafetyLevel = when {
        value < BATTERY_HEALTH_RED -> SafetyLevel.RED
        value < BATTERY_HEALTH_WARN -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }

    fun voltageProgress(value: Double?): Float =
        if (value == null) 0f else (value / BATTERY_VOLTAGE_MAX).toFloat().coerceIn(0f, 1f)

    fun currentProgress(value: Double?): Float =
        if (value == null) 0f else (kotlin.math.abs(value) / BATTERY_CURRENT_MAX).toFloat().coerceIn(0f, 1f)

    fun healthProgress(value: Double?): Float =
        if (value == null) 0f else (value / 100.0).toFloat().coerceIn(0f, 1f)

    fun evaluateStatus(status: Int): SafetyLevel = when (status) {
        3 -> SafetyLevel.RED
        2 -> SafetyLevel.YELLOW
        else -> SafetyLevel.GREEN
    }
}

object BleConfig {
    const val DEVICE_NAME_PREFIX = "EVWatch"

    fun isEvWatchDeviceName(name: String?): Boolean =
        !name.isNullOrBlank() && name.trim().startsWith(DEVICE_NAME_PREFIX, ignoreCase = true)

    // Replace these placeholder UUIDs with your ESP32 GATT service/characteristic UUIDs
    const val SERVICE_UUID = "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
    const val CHAR_WIFI_LIST_UUID = "beb5483e-36e1-4688-b7f5-ea07361b26a8"
    const val CHAR_CREDENTIALS_WRITE_UUID = "beb5483e-36e1-4688-b7f5-ea07361b26a9"
    const val CHAR_STATUS_UUID = "beb5483e-36e1-4688-b7f5-ea07361b26aa"
    const val CLIENT_CHAR_CONFIG_UUID = "00002902-0000-1000-8000-00805f9b34fb"
}
