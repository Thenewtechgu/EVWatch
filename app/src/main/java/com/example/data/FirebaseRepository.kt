package com.example.data

import android.content.Context
import android.util.Log
import com.example.R
import com.example.model.Device
import com.example.model.Reading
import com.google.android.gms.tasks.Task
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.snapshots
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

enum class OperationType(val value: String) {
    CREATE("create"),
    UPDATE("update"),
    DELETE("delete"),
    LIST("list"),
    GET("get"),
    WRITE("write"),
}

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

class FirebaseRepository(context: Context) {

    private val appContext = context.applicationContext
    private val auth: FirebaseAuth = Firebase.auth
    private val db: FirebaseFirestore = FirebaseFirestore.getInstance(
        appContext.getString(R.string.firestore_database_id)
    )
    private val projectId: String = runCatching {
        appContext.getString(R.string.project_id)
    }.getOrDefault("")
    private val functionsClient = FirebaseRestClient(projectId)

    private fun requireUserId(): String {
        return auth.currentUser?.uid
            ?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("User must be signed in before accessing Firestore.")
    }

    fun handleFirestoreError(
        exception: Throwable,
        operationType: OperationType,
        path: String?
    ): String {
        val causes = generateSequence(exception) { it.cause }
        val rootError = causes.firstOrNull { it is FirebaseFirestoreException }
            ?: causes.firstOrNull { it !is CancellationException }
            ?: exception

        val currentUser = auth.currentUser
        val providerInfoList = currentUser?.providerData?.map { provider ->
            JSONObject().apply {
                put("providerId", provider.providerId)
                put("email", provider.email)
            }
        } ?: emptyList()

        val authInfoJson = JSONObject().apply {
            put("userId", currentUser?.uid)
            put("email", currentUser?.email)
            put("emailVerified", currentUser?.isEmailVerified)
            put("tenantId", currentUser?.tenantId)
            put("providerInfo", JSONArray(providerInfoList))
        }

        val errorInfoJson = JSONObject().apply {
            put("error", rootError.message ?: rootError.toString())
            put("operationType", operationType.value)
            put("path", path)
            put("authInfo", authInfoJson)
        }

        val jsonString = errorInfoJson.toString()
        Log.e("FirestoreError", "Firestore Error: $jsonString")
        return jsonString
    }

    suspend fun fetchDevices(uid: String): List<Device> {
        if (uid.isBlank() || auth.currentUser?.uid != uid) return emptyList()
        val path = "users/$uid/devices"
        return try {
            val snap = db.collection("users")
                .document(uid)
                .collection("devices")
                .orderBy("createdAt", Query.Direction.ASCENDING)
                .get()
                .awaitResult()
            snap.documents.map { doc ->
                val name = doc.getString("name")?.takeIf { it.isNotBlank() } ?: doc.id
                val createdAt = doc.getTimestamp("createdAt")?.toDate()?.toString().orEmpty()
                Device(
                    id = doc.id,
                    userId = uid,
                    deviceId = doc.id,
                    name = name,
                    createdAt = createdAt
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, path)
            throw e
        }
    }

    fun observeCurrentHourReadings(
        uid: String,
        deviceId: String,
        hourDocId: String
    ): Flow<List<Reading>> = flow {
        if (uid.isBlank() || auth.currentUser?.uid != uid) {
            emit(emptyList())
            return@flow
        }
        val path = "users/$uid/devices/$deviceId/hours/$hourDocId"
        emitAll(
            db.collection("users")
                .document(uid)
                .collection("devices")
                .document(deviceId)
                .collection("hours")
                .document(hourDocId)
                .snapshots()
                .map { snapshot -> flattenSnapshot(snapshot) }
                .catch { error ->
                    val firestoreError = generateSequence(error) { it.cause }
                        .filterIsInstance<FirebaseFirestoreException>()
                        .firstOrNull()
                    if (firestoreError == null && error is CancellationException) throw error
                    val exceptionToLog = firestoreError ?: (error as? Exception)
                    if (exceptionToLog != null && auth.currentUser?.uid == uid) {
                        handleFirestoreError(exceptionToLog, OperationType.GET, path)
                    }
                    throw error
                }
        )
    }

    suspend fun fetchHoursWindow(
        uid: String,
        deviceId: String,
        minStartSec: Long,
        maxStartExclusiveSec: Long? = null
    ): Pair<List<Reading>, Long> {
        if (uid.isBlank() || auth.currentUser?.uid != uid) return emptyList<Reading>() to 0L
        val path = "users/$uid/devices/$deviceId/hours"
        return try {
            var q: Query = db.collection("users")
                .document(uid)
                .collection("devices")
                .document(deviceId)
                .collection("hours")
                .whereGreaterThanOrEqualTo("start", minStartSec)

            if (maxStartExclusiveSec != null) {
                q = q.whereLessThan("start", maxStartExclusiveSec)
            }

            val snap = q.orderBy("start", Query.Direction.ASCENDING)
                .get()
                .awaitResult()

            val flattened = mutableListOf<Reading>()
            var newestStart = 0L
            for (doc in snap.documents) {
                val startVal = (doc.get("start") as? Number)?.toLong() ?: 0L
                if (startVal > newestStart) newestStart = startVal
                flattened.addAll(flattenSnapshot(doc))
            }
            flattened.sortBy { it.tsEpochSec }
            flattened to newestStart
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.LIST, path)
            throw e
        }
    }

    suspend fun claimDevice(deviceId: String, name: String): ClaimedDeviceResult {
        val user = auth.currentUser ?: throw IllegalStateException("Not authenticated")
        val idToken = user.getIdToken(false).awaitResult().token
            ?: throw IllegalStateException("Missing Firebase ID token")
        return functionsClient.claimDevice(idToken = idToken, deviceId = deviceId, name = name)
    }

    suspend fun removeDevice(deviceId: String): Result<Unit> {
        return try {
            val user = auth.currentUser ?: throw IllegalStateException("Not authenticated")
            val idToken = user.getIdToken(false).awaitResult().token
                ?: throw IllegalStateException("Missing Firebase ID token")
            functionsClient.removeDevice(idToken = idToken, deviceId = deviceId)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, "users/${auth.currentUser?.uid}/devices/$deviceId")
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

    private fun flattenSnapshot(doc: DocumentSnapshot): List<Reading> {
        if (!doc.exists()) return emptyList()
        val rawMap = doc.get("readings") as? Map<*, *> ?: return emptyList()
        val list = ArrayList<Reading>(rawMap.size)
        for ((keyObj, valueObj) in rawMap) {
            val tsSec = (keyObj as? String)?.toLongOrNull() ?: continue
            val arr = valueObj as? List<*> ?: continue
            if (arr.size < 5) continue

            val rTemp = (arr[0] as? Number)?.toDouble() ?: continue
            val temp = (arr[1] as? Number)?.toDouble() ?: continue
            val mq135 = (arr[2] as? Number)?.toDouble() ?: continue
            val tvocs = (arr[3] as? Number)?.toDouble() ?: continue
            val status = ((arr[4] as? Number)?.toInt() ?: 1).coerceIn(1, 3)
            val voltage = if (arr.size > 5) (arr[5] as? Number)?.toDouble() else null
            val current = if (arr.size > 6) (arr[6] as? Number)?.toDouble() else null
            val healthPercent = if (arr.size > 7) {
                (arr[7] as? Number)?.toDouble()?.coerceIn(0.0, 100.0)
            } else {
                null
            }

            list.add(
                Reading(
                    tsEpochSec = tsSec,
                    rTemp = rTemp,
                    temp = temp,
                    mq135 = mq135,
                    tvocs = tvocs,
                    status = status,
                    voltage = voltage,
                    current = current,
                    healthPercent = healthPercent
                )
            )
        }
        list.sortBy { it.tsEpochSec }
        return list
    }
}
