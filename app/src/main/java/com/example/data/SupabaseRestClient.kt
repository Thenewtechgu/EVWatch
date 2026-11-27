package com.example.data

import com.example.BuildConfig
import com.example.model.ChargingStatus
import com.example.model.Device
import com.example.model.Reading
import com.example.model.SensorSnapshot
import com.example.model.TimeRange
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import kotlin.math.ceil

internal fun parseSensorSnapshot(response: JSONObject): SensorSnapshot? {
    val snapshot = response.optJSONObject("sensorSnapshot") ?: return null
    fun value(field: String): Double? = (snapshot.opt(field) as? Number)?.toDouble()?.takeIf { it.isFinite() }

    val sampleEpochSec = (response.opt("sampleEpochSec") as? Number)?.toLong()
        ?.takeIf { it in 1L..253402300799L }
    return SensorSnapshot(
        sampleEpochSec = sampleEpochSec,
        ambientTemperature = value("r_temp"),
        batteryTemperature = value("temp"),
        mq135Raw = value("mq135")?.toInt(),
        tvocPpb = value("tvocs")?.toInt()
    )
}

data class ClaimedDeviceResult(
    val deviceId: String,
    val name: String,
    val deviceKey: String
)

class SupabaseRestClient(
    private val supabaseUrl: String = BuildConfig.SUPABASE_URL,
    private val supabaseAnonKey: String = BuildConfig.SUPABASE_ANON_KEY
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private fun requireConfig(): Pair<String, String> {
        val cleanUrl = supabaseUrl.trim().trimEnd('/')
        val cleanKey = supabaseAnonKey.trim()
        if (
            cleanUrl.isEmpty() ||
            cleanUrl == "SUPABASE_URL_DEFAULT_VALUE" ||
            !cleanUrl.startsWith("https://") ||
            cleanKey.isEmpty() ||
            cleanKey == "SUPABASE_ANON_KEY_DEFAULT_VALUE"
        ) {
            throw IllegalStateException(
                "Missing SUPABASE_URL or SUPABASE_ANON_KEY. Add them in AI Studio Secrets."
            )
        }
        return cleanUrl to cleanKey
    }

    private fun appApiUrl(action: String, params: Map<String, String> = emptyMap()): String {
        val (baseUrl, _) = requireConfig()
        val builder = "$baseUrl/functions/v1/app-api".toHttpUrlOrNull()?.newBuilder()
            ?: throw IllegalStateException("Invalid SUPABASE_URL: $baseUrl")
        builder.addQueryParameter("action", action)
        for ((k, v) in params) {
            builder.addQueryParameter(k, v)
        }
        return builder.build().toString()
    }

    private fun Request.Builder.withSupabaseHeaders(firebaseIdToken: String): Request.Builder {
        val (_, anonKey) = requireConfig()
        val builder = header("apikey", anonKey)
            .header("X-Firebase-Token", firebaseIdToken)
        if (anonKey.count { it == '.' } == 2) {
            builder.header("Authorization", "Bearer $anonKey")
        }
        return builder
    }

    suspend fun fetchDevices(firebaseIdToken: String, uid: String): List<Device> =
        withContext(Dispatchers.IO) {
            val req = Request.Builder()
                .url(appApiUrl("devices"))
                .withSupabaseHeaders(firebaseIdToken)
                .get()
                .build()
            val respJson = executeJson(req)
            val arr = respJson.optJSONArray("devices") ?: return@withContext emptyList()
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    val deviceId = o.optString("device_id")
                    if (deviceId.isNotBlank()) {
                        add(
                            Device(
                                id = o.optString("id", deviceId),
                                userId = o.optString("user_id", uid),
                                deviceId = deviceId,
                                name = o.optString("name", deviceId).ifBlank { deviceId },
                                createdAt = o.optString("created_at", "")
                            )
                        )
                    }
                }
            }
        }

    suspend fun fetchChargingStatus(token: String, deviceId: String): ChargingStatus =
        withContext(Dispatchers.IO) {
            val request = Request.Builder()
                .url(appApiUrl("charging", mapOf("deviceId" to deviceId)))
                .withSupabaseHeaders(token)
                .get()
                .build()
            parseChargingStatus(executeJson(request))
        }

    suspend fun requestCharging(
        token: String,
        deviceId: String,
        enabled: Boolean,
        session: String?
    ): ChargingStatus = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("deviceId", deviceId)
            .put("enabled", enabled)
            .put("session", session ?: JSONObject.NULL)
        val request = Request.Builder()
            .url(appApiUrl("charging"))
            .withSupabaseHeaders(token)
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        parseChargingStatus(executeJson(request))
    }

    private fun parseChargingStatus(json: JSONObject) = ChargingStatus(
        session = if (json.isNull("session")) null else json.getString("session"),
        reportedOn = if (json.isNull("reportedOn")) null else json.getBoolean("reportedOn"),
        ready = json.getBoolean("ready"),
        requestedOn = json.getBoolean("requestedOn"),
        sensorSnapshot = parseSensorSnapshot(json)
    )

    suspend fun claimDevice(
        firebaseIdToken: String,
        deviceId: String,
        name: String
    ): ClaimedDeviceResult = withContext(Dispatchers.IO) {
        val body = JSONObject().apply {
            put("deviceId", deviceId)
            put("name", name)
        }
        val req = Request.Builder()
            .url(appApiUrl("claim"))
            .withSupabaseHeaders(firebaseIdToken)
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        val respJson = executeJson(req)
        ClaimedDeviceResult(
            deviceId = respJson.getString("deviceId"),
            name = respJson.getString("name"),
            deviceKey = respJson.getString("deviceKey")
        )
    }

    suspend fun renameDevice(token: String, deviceId: String, name: String): String =
        withContext(Dispatchers.IO) {
            val body = JSONObject().put("deviceId", deviceId).put("name", name)
            val request = Request.Builder()
                .url(appApiUrl("rename"))
                .withSupabaseHeaders(token)
                .post(body.toString().toRequestBody(JSON_MEDIA))
                .build()
            executeJson(request).getString("name")
        }

    suspend fun removeDevice(firebaseIdToken: String, deviceId: String) =
        withContext(Dispatchers.IO) {
            val body = JSONObject().apply {
                put("deviceId", deviceId)
            }
            val req = Request.Builder()
                .url(appApiUrl("remove"))
                .withSupabaseHeaders(firebaseIdToken)
                .post(body.toString().toRequestBody(JSON_MEDIA))
                .build()
            executeJson(req)
            Unit
        }

    suspend fun fetchReadingsSince(
        firebaseIdToken: String,
        deviceId: String,
        sinceEpochSec: Long,
        limit: Int = 1500
    ): List<Reading> = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(
                appApiUrl(
                    action = "readings",
                    params = mapOf(
                        "deviceId" to deviceId,
                        "sinceEpochSec" to sinceEpochSec.coerceAtLeast(0L).toString(),
                        "limit" to limit.toString()
                    )
                )
            )
            .withSupabaseHeaders(firebaseIdToken)
            .get()
            .build()
        val respJson = executeJson(req)
        val arr = respJson.optJSONArray("readings") ?: return@withContext emptyList()
        buildList {
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val tsSec = parseIsoTimestampToEpochSec(o.optString("ts")) ?: continue
                add(
                    Reading(
                        tsEpochSec = tsSec,
                        rTemp = o.optDouble("r_temp", 0.0),
                        temp = o.optDouble("temp", 0.0),
                        mq135 = o.optDouble("mq135", 0.0),
                        tvocs = o.optDouble("tvocs", 0.0),
                        status = o.optInt("status", 1).coerceIn(1, 3),
                        voltage = if (o.has("voltage") && !o.isNull("voltage")) o.optDouble("voltage") else null,
                        current = if (o.has("current") && !o.isNull("current")) o.optDouble("current") else null,
                        healthPercent = if (o.has("health") && !o.isNull("health")) {
                            o.optDouble("health").coerceIn(0.0, 100.0)
                        } else null
                    )
                )
            }
        }.sortedBy { it.tsEpochSec }
    }

    suspend fun fetchChartSeries(
        firebaseIdToken: String,
        deviceId: String,
        range: TimeRange
    ): List<Reading> = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(
                appApiUrl(
                    action = "chart",
                    params = mapOf(
                        "deviceId" to deviceId,
                        "range" to range.apiValue
                    )
                )
            )
            .withSupabaseHeaders(firebaseIdToken)
            .get()
            .build()
        val respJson = executeJson(req)
        val arr = respJson.optJSONArray("points") ?: return@withContext emptyList()
        buildList {
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val tsSec = o.optLong("ts_epoch", 0L)
                if (tsSec <= 0L) continue
                add(
                    Reading(
                        tsEpochSec = tsSec,
                        rTemp = o.optDouble("r_temp", 0.0),
                        temp = o.optDouble("temp", 0.0),
                        mq135 = o.optDouble("mq135", 0.0),
                        tvocs = o.optDouble("tvocs", 0.0),
                        status = o.optInt("status", 1).coerceIn(1, 3),
                        voltage = if (o.has("voltage") && !o.isNull("voltage")) o.optDouble("voltage") else null,
                        current = if (o.has("current") && !o.isNull("current")) o.optDouble("current") else null,
                        healthPercent = if (o.has("health") && !o.isNull("health")) {
                            o.optDouble("health").coerceIn(0.0, 100.0)
                        } else null
                    )
                )
            }
        }.sortedBy { it.tsEpochSec }
    }

    private fun executeJson(request: Request): JSONObject {
        client.newCall(request).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw IOException(parseErrorMessage(raw, resp.code, request.url.toString()))
            }
            return if (raw.isBlank()) JSONObject() else JSONObject(raw)
        }
    }

    private fun parseErrorMessage(raw: String, code: Int, url: String): String {
        val parsed = runCatching {
            val obj = JSONObject(raw)
            obj.optString("error").takeIf { it.isNotBlank() }
                ?: obj.optString("message").takeIf { it.isNotBlank() }
                ?: obj.optString("msg").takeIf { it.isNotBlank() }
        }.getOrNull()

        if (parsed != null) return parsed
        if (code == 404) {
            return "HTTP 404: Supabase Edge Function not found at $url. Deploy supabase/functions/app-api & ingest."
        }
        return "HTTP $code"
    }

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
        private val ISO_REGEX = Regex(
            """^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$"""
        )

        fun parseIsoTimestampToEpochSec(raw: String?): Long? {
            if (raw.isNullOrBlank()) return null
            val match = ISO_REGEX.matchEntire(raw.trim()) ?: return null
            val base = match.groupValues[1]
            val tzRaw = match.groupValues[2]

            val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            val utcMs = runCatching { sdf.parse(base)?.time }.getOrNull() ?: return null
            var offsetSec = 0L
            if (tzRaw.isNotEmpty() && tzRaw != "Z") {
                val sign = if (tzRaw.startsWith("-")) -1L else 1L
                val digits = tzRaw.drop(1).replace(":", "")
                if (digits.length == 4) {
                    val hh = digits.substring(0, 2).toLongOrNull() ?: 0L
                    val mm = digits.substring(2, 4).toLongOrNull() ?: 0L
                    offsetSec = sign * (hh * 3600L + mm * 60L)
                }
            }
            return (utcMs / 1000L) - offsetSec
        }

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
