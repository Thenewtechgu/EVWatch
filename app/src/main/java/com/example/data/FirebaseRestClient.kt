package com.example.data

import com.example.model.Reading
import com.example.model.TimeRange
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import kotlin.math.ceil

data class ClaimedDeviceResult(
    val deviceId: String,
    val name: String,
    val deviceKey: String
)

class FirebaseRestClient(private val projectId: String = "") {

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private fun functionsBaseUrl(): String =
        "https://asia-southeast1-$projectId.cloudfunctions.net"

    suspend fun claimDevice(
        idToken: String,
        deviceId: String,
        name: String
    ): ClaimedDeviceResult = withContext(Dispatchers.IO) {
        val body = JSONObject().apply {
            put("data", JSONObject().apply {
                put("deviceId", deviceId)
                put("name", name)
            })
        }
        val req = Request.Builder()
            .url("${functionsBaseUrl()}/claimDevice")
            .header("Authorization", "Bearer $idToken")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        val respJson = executeJson(req)
        val result = respJson.getJSONObject("result")
        ClaimedDeviceResult(
            deviceId = result.getString("deviceId"),
            name = result.getString("name"),
            deviceKey = result.getString("deviceKey")
        )
    }

    suspend fun removeDevice(idToken: String, deviceId: String) = withContext(Dispatchers.IO) {
        val body = JSONObject().apply {
            put("data", JSONObject().apply {
                put("deviceId", deviceId)
            })
        }
        val req = Request.Builder()
            .url("${functionsBaseUrl()}/removeDevice")
            .header("Authorization", "Bearer $idToken")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        executeJson(req)
        Unit
    }

    private fun executeJson(request: Request): JSONObject {
        client.newCall(request).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw IOException(parseErrorMessage(raw, resp.code))
            }
            return if (raw.isBlank()) JSONObject() else JSONObject(raw)
        }
    }

    private fun parseErrorMessage(raw: String, code: Int): String {
        return try {
            val obj = JSONObject(raw)
            val errObj = obj.optJSONObject("error")
            errObj?.optString("message")?.takeIf { it.isNotBlank() }
                ?: obj.optString("message").takeIf { it.isNotBlank() }
                ?: "HTTP $code"
        } catch (_: Exception) {
            "HTTP $code"
        }
    }

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        fun formatUtcHourDocId(epochSec: Long): String {
            val sdf = SimpleDateFormat("yyyyMMddHH", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            return sdf.format(Date(epochSec * 1000L))
        }

        fun currentUtcHourStartSec(nowSec: Long = System.currentTimeMillis() / 1000L): Long =
            (nowSec / 3600L) * 3600L

        fun computeChartSeries(
            readings: List<Reading>,
            range: TimeRange,
            nowSec: Long = System.currentTimeMillis() / 1000L
        ): List<Reading> {
            return when (range) {
                TimeRange.HOUR -> {
                    val cutoff = nowSec - 3600L
                    val raw = readings.filter { it.tsEpochSec >= cutoff }.sortedBy { it.tsEpochSec }
                    val maxPoints = 120
                    if (raw.size <= maxPoints) raw
                    else {
                        val step = ceil(raw.size.toDouble() / maxPoints).toInt().coerceAtLeast(1)
                        raw.filterIndexed { index, _ -> index % step == 0 || index == raw.lastIndex }
                    }
                }
                TimeRange.DAY -> aggregateByBucket(readings, nowSec - 24L * 3600L, 3600L)
                TimeRange.WEEK -> aggregateByBucket(readings, nowSec - 7L * 86400L, 86400L)
                TimeRange.TWO_WEEKS -> aggregateByBucket(readings, nowSec - 14L * 86400L, 86400L)
            }
        }

        private fun aggregateByBucket(
            readings: List<Reading>,
            cutoffSec: Long,
            bucketSeconds: Long
        ): List<Reading> {
            val grouped = readings
                .filter { it.tsEpochSec >= cutoffSec }
                .groupBy { (it.tsEpochSec / bucketSeconds) * bucketSeconds }

            return grouped.entries
                .sortedBy { it.key }
                .map { (bucketTs, items) ->
                    val count = items.size.toDouble().coerceAtLeast(1.0)
                    val voltageValues = items.mapNotNull { it.voltage }
                    val currentValues = items.mapNotNull { it.current }
                    val healthValues = items.mapNotNull { it.healthPercent }
                    Reading(
                        tsEpochSec = bucketTs,
                        rTemp = items.sumOf { it.rTemp } / count,
                        temp = items.sumOf { it.temp } / count,
                        mq135 = items.sumOf { it.mq135 } / count,
                        tvocs = items.sumOf { it.tvocs } / count,
                        status = items.maxOf { it.status },
                        voltage = voltageValues.takeIf { it.isNotEmpty() }?.average(),
                        current = currentValues.takeIf { it.isNotEmpty() }?.average(),
                        healthPercent = healthValues.takeIf { it.isNotEmpty() }?.average()
                    )
                }
        }
    }
}
