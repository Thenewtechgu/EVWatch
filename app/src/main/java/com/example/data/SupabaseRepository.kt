package com.example.data

import com.example.model.Device
import com.example.model.Reading
import com.example.model.TimeRange
import com.google.android.gms.tasks.Task
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

suspend fun <T> Task<T>.awaitResult(): T = suspendCancellableCoroutine { cont ->
    addOnCompleteListener { task ->
        if (task.isCanceled) {
            cont.cancel()
        } else if (task.isSuccessful) {
            @Suppress("UNCHECKED_CAST")
            cont.resume(task.result as T)
        } else {
            cont.resumeWithException(task.exception ?: IllegalStateException("Firebase task failed"))
        }
    }
}

class SupabaseRepository {

    private val auth: FirebaseAuth = Firebase.auth
    private val client = SupabaseRestClient()

    private suspend fun requireFirebaseIdToken(): String {
        val user = auth.currentUser
            ?: throw IllegalStateException("User must be signed in with Firebase Auth first.")
        return user.getIdToken(false).awaitResult().token
            ?: throw IllegalStateException("Missing Firebase ID token")
    }

    suspend fun fetchDevices(uid: String): List<Device> {
        if (uid.isBlank() || auth.currentUser?.uid != uid) return emptyList()
        val token = requireFirebaseIdToken()
        return client.fetchDevices(token, uid)
    }

    suspend fun fetchReadingsSince(
        uid: String,
        deviceId: String,
        sinceEpochSec: Long
    ): List<Reading> {
        if (uid.isBlank() || auth.currentUser?.uid != uid) return emptyList()
        val token = requireFirebaseIdToken()
        val all = mutableListOf<Reading>()
        var cursor = sinceEpochSec
        repeat(10) {
            val batch = client.fetchReadingsSince(
                firebaseIdToken = token,
                deviceId = deviceId,
                sinceEpochSec = cursor,
                limit = 1500
            )
            if (batch.isEmpty()) return all
            all.addAll(batch)
            if (batch.size < 1500) return all
            cursor = batch.last().tsEpochSec
        }
        return all
    }

    suspend fun fetchChartSeries(
        uid: String,
        deviceId: String,
        range: TimeRange
    ): List<Reading> {
        if (uid.isBlank() || auth.currentUser?.uid != uid) return emptyList()
        val token = requireFirebaseIdToken()
        return client.fetchChartSeries(token, deviceId, range)
    }

    fun observeLiveReadings(
        uid: String,
        deviceId: String,
        initialLatestEpochSec: Long
    ): Flow<List<Reading>> = flow {
        var cursor = initialLatestEpochSec
        while (currentCoroutineContext().isActive) {
            if (uid.isBlank() || auth.currentUser?.uid != uid) return@flow
            val rows = fetchReadingsSince(uid, deviceId, cursor)
            if (rows.isNotEmpty()) {
                cursor = rows.last().tsEpochSec
                emit(rows)
            } else {
                emit(emptyList())
            }
            delay(LIVE_POLL_INTERVAL_MS)
        }
    }

    suspend fun fetchChargingStatus(deviceId: String) =
        client.fetchChargingStatus(requireFirebaseIdToken(), deviceId)

    suspend fun requestCharging(deviceId: String, enabled: Boolean, session: String?) =
        client.requestCharging(requireFirebaseIdToken(), deviceId, enabled, session)

    suspend fun claimDevice(deviceId: String, name: String): ClaimedDeviceResult {
        val token = requireFirebaseIdToken()
        return client.claimDevice(token, deviceId, name)
    }

    suspend fun renameDevice(deviceId: String, name: String): String =
        client.renameDevice(requireFirebaseIdToken(), deviceId, name)

    suspend fun removeDevice(deviceId: String): Result<Unit> {
        return try {
            val token = requireFirebaseIdToken()
            client.removeDevice(token, deviceId)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun sendPasswordResetEmail(email: String): Result<Unit> {
        return try {
            auth.sendPasswordResetEmail(email.trim()).awaitResult()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    companion object {
        private const val LIVE_POLL_INTERVAL_MS = 5_000L
    }
}
