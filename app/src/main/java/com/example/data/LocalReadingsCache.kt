package com.example.data

import android.content.Context
import com.example.model.Reading
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class DeviceCacheMeta(
    val newestHourStart: Long,
    val hasFullHistory: Boolean
)

/**
 * Lightweight on-device JSON cache (matching the PWA's IndexedDB cache behavior).
 * Prunes readings older than 14 days on every launch and supports clearing per-device or all cache.
 */
class LocalReadingsCache(private val context: Context) {

    private val cacheDir: File
        get() = File(context.filesDir, "readings_cache").apply { if (!exists()) mkdirs() }

    private fun safeId(deviceId: String): String =
        deviceId.replace(Regex("[^A-Za-z0-9_.-]"), "_")

    private fun readingsFile(deviceId: String): File =
        File(cacheDir, "${safeId(deviceId)}_readings.json")

    private fun metaFile(deviceId: String): File =
        File(cacheDir, "${safeId(deviceId)}_meta.json")

    suspend fun pruneExpiredAll() = withContext(Dispatchers.IO) {
        val cutoff = System.currentTimeMillis() / 1000L - RETENTION_SECONDS
        cacheDir.listFiles()?.filter { it.name.endsWith("_readings.json") }?.forEach { file ->
            runCatching {
                val arr = JSONArray(file.readText())
                val kept = JSONArray()
                for (i in 0 until arr.length()) {
                    val obj = arr.getJSONObject(i)
                    if (obj.optLong("t", 0L) >= cutoff) kept.put(obj)
                }
                file.writeText(kept.toString())
            }
        }
    }

    suspend fun getReadings(deviceId: String): List<Reading> = withContext(Dispatchers.IO) {
        val file = readingsFile(deviceId)
        if (!file.exists()) return@withContext emptyList()
        val cutoff = System.currentTimeMillis() / 1000L - RETENTION_SECONDS
        runCatching {
            val arr = JSONArray(file.readText())
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    val ts = o.optLong("t", 0L)
                    if (ts >= cutoff) {
                        add(
                            Reading(
                                tsEpochSec = ts,
                                rTemp = o.optDouble("r", 0.0),
                                temp = o.optDouble("tp", 0.0),
                                mq135 = o.optDouble("m", 0.0),
                                tvocs = o.optDouble("v", 0.0),
                                status = o.optInt("s", 1).coerceIn(1, 3),
                                voltage = if (o.has("vlt") && !o.isNull("vlt")) o.optDouble("vlt") else null,
                                current = if (o.has("cur") && !o.isNull("cur")) o.optDouble("cur") else null,
                                healthPercent = if (o.has("soh") && !o.isNull("soh")) o.optDouble("soh") else null
                            )
                        )
                    }
                }
            }.sortedBy { it.tsEpochSec }
        }.getOrDefault(emptyList())
    }

    suspend fun upsertReadings(deviceId: String, incoming: List<Reading>): List<Reading> =
        withContext(Dispatchers.IO) {
            if (incoming.isEmpty()) return@withContext getReadings(deviceId)
            val cutoff = System.currentTimeMillis() / 1000L - RETENTION_SECONDS
            val merged = LinkedHashMap<Long, Reading>()
            for (r in getReadings(deviceId)) {
                if (r.tsEpochSec >= cutoff) merged[r.tsEpochSec] = r
            }
            for (r in incoming) {
                if (r.tsEpochSec >= cutoff) merged[r.tsEpochSec] = r
            }
            val sorted = merged.values.sortedBy { it.tsEpochSec }
            val arr = JSONArray()
            for (r in sorted) {
                arr.put(
                    JSONObject().apply {
                        put("t", r.tsEpochSec)
                        put("r", r.rTemp)
                        put("tp", r.temp)
                        put("m", r.mq135)
                        put("v", r.tvocs)
                        put("s", r.status)
                        r.voltage?.let { put("vlt", it) }
                        r.current?.let { put("cur", it) }
                        r.healthPercent?.let { put("soh", it) }
                    }
                )
            }
            readingsFile(deviceId).writeText(arr.toString())
            sorted
        }

    suspend fun getMeta(deviceId: String): DeviceCacheMeta? = withContext(Dispatchers.IO) {
        val file = metaFile(deviceId)
        if (!file.exists()) return@withContext null
        runCatching {
            val o = JSONObject(file.readText())
            DeviceCacheMeta(
                newestHourStart = o.optLong("newestHourStart", 0L),
                hasFullHistory = o.optBoolean("hasFullHistory", false)
            )
        }.getOrNull()
    }

    suspend fun setMeta(deviceId: String, meta: DeviceCacheMeta) = withContext(Dispatchers.IO) {
        val o = JSONObject().apply {
            put("newestHourStart", meta.newestHourStart)
            put("hasFullHistory", meta.hasFullHistory)
        }
        metaFile(deviceId).writeText(o.toString())
    }

    suspend fun clearDevice(deviceId: String) = withContext(Dispatchers.IO) {
        readingsFile(deviceId).delete()
        metaFile(deviceId).delete()
    }

    suspend fun clearAll() = withContext(Dispatchers.IO) {
        cacheDir.listFiles()?.forEach { it.delete() }
    }

    companion object {
        const val RETENTION_SECONDS = 14L * 86400L
    }
}
