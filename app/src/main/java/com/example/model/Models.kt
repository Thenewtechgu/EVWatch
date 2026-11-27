package com.example.model

enum class SafetyLevel {
    GREEN,
    YELLOW,
    RED
}

enum class TimeRange(val apiValue: String) {
    HOUR("hour"),
    DAY("day"),
    WEEK("week"),
    TWO_WEEKS("two_weeks")
}

enum class ChartMetric {
    TVOC,
    MQ135,
    TEMPERATURE
}

data class Device(
    val id: String,
    val userId: String,
    val deviceId: String,
    val name: String,
    val createdAt: String
)

data class ChargingStatus(
    val session: String?,
    val reportedOn: Boolean?,
    val ready: Boolean,
    val requestedOn: Boolean,
    val sensorSnapshot: SensorSnapshot? = null
)

data class SensorSnapshot(
    val sampleEpochSec: Long?,
    val ambientTemperature: Double?,
    val batteryTemperature: Double?,
    val mq135Raw: Int?,
    val tvocPpb: Int?
) {
    fun isStaleAt(nowEpochSec: Long): Boolean =
        sampleEpochSec == null || nowEpochSec - sampleEpochSec >= STALE_AFTER_SECONDS ||
            sampleEpochSec - nowEpochSec > 30L

    companion object {
        const val STALE_AFTER_SECONDS = 25L
    }
}

data class DeviceConnection(
    val isOnline: Boolean,
    private val verifiedAtMs: Long
) {
    fun isFreshAt(nowMs: Long): Boolean = nowMs - verifiedAtMs < 15_000L
}

fun ChargingStatus.toDeviceConnection(verifiedAtMs: Long): DeviceConnection =
    DeviceConnection(isOnline = session != null, verifiedAtMs = verifiedAtMs)

data class Reading(
    val tsEpochSec: Long,
    val rTemp: Double,
    val temp: Double,
    val mq135: Double,
    val tvocs: Double,
    val status: Int,
    val voltage: Double? = null,
    val current: Double? = null,
    val healthPercent: Double? = null
) {
    val tsEpochMs: Long get() = tsEpochSec * 1000L
}

data class WifiNetwork(
    val ssid: String,
    val rssi: Int
)

data class BleScannedDevice(
    val id: String,
    val name: String,
    val rssi: Int
)

enum class BleProvisionState {
    IDLE,
    SCANNING,
    DEVICE_FOUND,
    LOADING_WIFI,
    CHOOSE_NETWORK,
    ENTERING_PASSWORD,
    CONNECTING,
    SUCCESS,
    ERROR
}

enum class BleConnectionAck {
    CONNECTING,
    CONNECTED,
    FAILED
}

enum class AppScreen {
    HOME,
    LOGIN,
    CONNECT_DEVICE,
    DASHBOARD,
    SETTINGS
}
