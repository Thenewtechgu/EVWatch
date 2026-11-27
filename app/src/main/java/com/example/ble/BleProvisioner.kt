package com.example.ble

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import com.example.config.BleConfig
import com.example.model.BleConnectionAck
import com.example.model.BleScannedDevice
import com.example.model.WifiNetwork
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Clean BLE provisioning interface mirroring the web/React Native contract:
 * scan, connect, readWifiList, sendCredentials.
 */
interface BleProvisioner {
    fun isBleSupported(): Boolean
    suspend fun scan(timeoutMs: Long = 6000L): List<BleScannedDevice>
    suspend fun connect(deviceId: String)
    fun requireProvisioningService()
    suspend fun readDeviceName(): String?
    suspend fun readWifiList(): List<WifiNetwork>
    fun sendCredentials(ssid: String, password: String, deviceKey: String): Flow<BleConnectionAck>
    fun disconnect()
}

internal fun bleRuntimePermissions(): Array<String> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
    } else {
        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }

internal fun Context.hasBlePermissions(): Boolean = bleRuntimePermissions().all {
    ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
}

internal class BluetoothDisabledException : IllegalStateException()

internal class BleScanFailedException(val code: Int) : IllegalStateException()

class AndroidBleProvisioner(private val context: Context) : BleProvisioner {

    private val bluetoothManager: BluetoothManager?
        get() = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager

    private val bluetoothAdapter: BluetoothAdapter?
        get() = bluetoothManager?.adapter

    private val serviceUuid = UUID.fromString(BleConfig.SERVICE_UUID)
    private val advertisedService = ParcelUuid(serviceUuid)
    private val gapService = UUID.fromString("00001800-0000-1000-8000-00805f9b34fb")
    private val gapDeviceName = UUID.fromString("00002a00-0000-1000-8000-00805f9b34fb")
    private val discoveredDevices = ConcurrentHashMap<String, BluetoothDevice>()
    private val gattOpMutex = Mutex()

    @Volatile
    private var activeGatt: BluetoothGatt? = null
    @Volatile
    private var connectDeferred: CompletableDeferred<Unit>? = null
    @Volatile
    private var characteristicReadDeferred: CompletableDeferred<String>? = null
    @Volatile
    private var wifiNotifyDeferred: CompletableDeferred<String>? = null
    @Volatile
    private var writeDeferred: CompletableDeferred<Unit>? = null
    @Volatile
    private var descriptorWriteDeferred: CompletableDeferred<Unit>? = null
    @Volatile
    private var statusListener: ((BleConnectionAck) -> Unit)? = null

    override fun isBleSupported(): Boolean =
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)

    @SuppressLint("MissingPermission")
    override suspend fun scan(timeoutMs: Long): List<BleScannedDevice> = withContext(Dispatchers.IO) {
        if (!context.hasBlePermissions()) throw SecurityException("Bluetooth permission required")
        val adapter = bluetoothAdapter ?: throw IllegalStateException("Bluetooth adapter unavailable")
        if (!adapter.isEnabled) throw BluetoothDisabledException()
        val scanner = adapter.bluetoothLeScanner
            ?: throw IllegalStateException("Bluetooth LE scanner unavailable")

        discoveredDevices.clear()
        val results = ConcurrentHashMap<String, BleScannedDevice>()
        val finished = CompletableDeferred<Int>()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                if (finished.isCompleted) return
                val device = result.device ?: return
                val record = result.scanRecord
                val name = record?.deviceName.evWatchName() ?: try {
                    device.name.evWatchName()
                } catch (_: SecurityException) {
                    null
                }
                val hasService = record?.serviceUuids?.contains(advertisedService) == true ||
                    record?.getServiceData(advertisedService) != null
                if (name == null && !hasService) return

                discoveredDevices[device.address] = device
                results.compute(device.address) { _, previous ->
                    BleScannedDevice(
                        id = device.address,
                        name = name ?: previous?.name.orEmpty(),
                        rssi = result.rssi
                    )
                }
            }

            override fun onScanFailed(errorCode: Int) {
                finished.complete(errorCode)
            }
        }
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()

        scanner.startScan(null, settings, callback)
        val failureCode = try {
            withTimeoutOrNull(timeoutMs) { finished.await() }
        } finally {
            finished.cancel()
            runCatching { scanner.stopScan(callback) }
        }
        if (!context.hasBlePermissions()) throw SecurityException("Bluetooth permission required")
        if (!adapter.isEnabled) throw BluetoothDisabledException()

        if (failureCode != null) throw BleScanFailedException(failureCode)

        // Give Android time to release scanning resources before opening GATT.
        delay(250L)
        results.values.sortedByDescending { it.rssi }
    }

    private fun String?.evWatchName(): String? =
        this?.trim()?.takeIf(BleConfig::isEvWatchDeviceName)

    @SuppressLint("MissingPermission")
    override suspend fun connect(deviceId: String) {
        val device = discoveredDevices[deviceId]
            ?: bluetoothAdapter?.getRemoteDevice(deviceId)
            ?: throw IllegalStateException("Device not found: $deviceId")

        var lastError: Throwable? = null
        repeat(2) { attempt ->
            if (attempt > 0) delay(400L)
            try {
                connectOnce(device)
                return
            } catch (t: Throwable) {
                disconnect()
                currentCoroutineContext().ensureActive()
                lastError = t
            }
        }
        throw (lastError ?: IllegalStateException("BLE connection failed"))
    }

    @SuppressLint("MissingPermission")
    private suspend fun connectOnce(device: BluetoothDevice) {
        disconnect()
        delay(150L)

        val deferred = CompletableDeferred<Unit>()
        connectDeferred = deferred

        val gattCallback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    connectDeferred?.completeExceptionally(
                        IllegalStateException("BLE connection failed (status=$status)")
                    )
                    return
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    // Request higher MTU (517) first so JSON Wi-Fi list & credentials fit cleanly.
                    val mtuStarted = runCatching { gatt.requestMtu(517) }.getOrDefault(false)
                    if (!mtuStarted && !gatt.discoverServices()) {
                        connectDeferred?.completeExceptionally(
                            IllegalStateException("Failed to start service discovery")
                        )
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    connectDeferred?.completeExceptionally(IllegalStateException("Disconnected"))
                }
            }

            override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                if (!gatt.discoverServices()) {
                    connectDeferred?.completeExceptionally(
                        IllegalStateException("Failed to start service discovery")
                    )
                }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                when {
                    status != BluetoothGatt.GATT_SUCCESS ->
                        deferred.completeExceptionally(
                            IllegalStateException("Service discovery failed (status=$status)")
                        )
                    gatt.getService(serviceUuid) == null ->
                        deferred.completeExceptionally(IllegalStateException("EVWatch BLE service not found"))
                    else -> deferred.complete(Unit)
                }
            }

            override fun onDescriptorWrite(
                gatt: BluetoothGatt,
                descriptor: BluetoothGattDescriptor,
                status: Int
            ) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    descriptorWriteDeferred?.complete(Unit)
                } else {
                    descriptorWriteDeferred?.completeExceptionally(
                        IllegalStateException("Descriptor write failed (status=$status)")
                    )
                }
            }

            @Deprecated("Deprecated in API 33")
            override fun onCharacteristicRead(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int
            ) {
                @Suppress("DEPRECATION")
                val bytes = characteristic.value ?: ByteArray(0)
                if (gatt === activeGatt) handleCharacteristicRead(characteristic.uuid, bytes, status)
            }

            override fun onCharacteristicRead(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray,
                status: Int
            ) {
                if (gatt === activeGatt) handleCharacteristicRead(characteristic.uuid, value, status)
            }

            override fun onCharacteristicWrite(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int
            ) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    writeDeferred?.complete(Unit)
                } else {
                    writeDeferred?.completeExceptionally(
                        IllegalStateException("Credential write failed (status=$status)")
                    )
                }
            }

            @Deprecated("Deprecated in API 33")
            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic
            ) {
                @Suppress("DEPRECATION")
                val bytes = characteristic.value ?: ByteArray(0)
                handleCharacteristicChanged(characteristic.uuid, bytes)
            }

            override fun onCharacteristicChanged(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray
            ) {
                handleCharacteristicChanged(characteristic.uuid, value)
            }
        }

        activeGatt = device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)

        withTimeout(15_000L) {
            deferred.await()
        }
    }

    private fun handleCharacteristicRead(uuid: UUID, value: ByteArray, status: Int) {
        val text = value.toString(Charsets.UTF_8)
        if (uuid == UUID.fromString(BleConfig.CHAR_WIFI_LIST_UUID) || uuid == gapDeviceName) {
            if (status == BluetoothGatt.GATT_SUCCESS) {
                characteristicReadDeferred?.complete(text)
            } else {
                characteristicReadDeferred?.completeExceptionally(
                    IllegalStateException("Failed to read Wi-Fi list (status=$status)")
                )
            }
        } else if (uuid == UUID.fromString(BleConfig.CHAR_STATUS_UUID) && status == BluetoothGatt.GATT_SUCCESS) {
            parseStatus(text)?.let { statusListener?.invoke(it) }
        }
    }

    private fun handleCharacteristicChanged(uuid: UUID, value: ByteArray) {
        val text = value.toString(Charsets.UTF_8)
        if (uuid == UUID.fromString(BleConfig.CHAR_STATUS_UUID)) {
            parseStatus(text)?.let { statusListener?.invoke(it) }
        } else if (uuid == UUID.fromString(BleConfig.CHAR_WIFI_LIST_UUID)) {
            val parsed = runCatching { parseWifiNetworks(text) }.getOrDefault(emptyList())
            if (parsed.isNotEmpty()) {
                wifiNotifyDeferred?.complete(text)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun enableNotifications(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic
    ) {
        gatt.setCharacteristicNotification(characteristic, true)
        val desc = characteristic.getDescriptor(UUID.fromString(BleConfig.CLIENT_CHAR_CONFIG_UUID))
            ?: return

        val deferred = CompletableDeferred<Unit>()
        descriptorWriteDeferred = deferred

        val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt.writeDescriptor(
                desc,
                BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            ) == BluetoothStatusCodes.SUCCESS
        } else {
            @Suppress("DEPRECATION")
            desc.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            @Suppress("DEPRECATION")
            gatt.writeDescriptor(desc)
        }

        if (!started) {
            descriptorWriteDeferred = null
            throw IllegalStateException("Failed to enable BLE notifications")
        }
        withTimeout(6_000L) {
            deferred.await()
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun readCharacteristicText(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic
    ): String {
        val deferred = CompletableDeferred<String>()
        characteristicReadDeferred = deferred
        try {
            check(gatt.readCharacteristic(characteristic)) { "Unable to initiate BLE characteristic read" }
            return withTimeout(10_000L) { deferred.await() }
        } finally {
            characteristicReadDeferred = null
        }
    }

    override fun requireProvisioningService() {
        if (!context.hasBlePermissions()) throw SecurityException("Bluetooth permission required")
        val service = activeGatt?.getService(serviceUuid)
            ?: throw IllegalStateException("Connect to the EVWatch BLE service first")
        check(
            service.getCharacteristic(UUID.fromString(BleConfig.CHAR_CREDENTIALS_WRITE_UUID)) != null &&
                service.getCharacteristic(UUID.fromString(BleConfig.CHAR_STATUS_UUID)) != null
        ) { "EVWatch provisioning characteristics are missing" }
    }

    @SuppressLint("MissingPermission")
    override suspend fun readDeviceName(): String? = gattOpMutex.withLock {
        val gatt = activeGatt ?: return@withLock null
        val characteristic = gatt.getService(gapService)?.getCharacteristic(gapDeviceName)
            ?: return@withLock null
        try {
            readCharacteristicText(gatt, characteristic).evWatchName()
        } catch (_: IllegalStateException) {
            null
        }
    }

    @SuppressLint("MissingPermission")
    override suspend fun readWifiList(): List<WifiNetwork> = gattOpMutex.withLock {
        val gatt = activeGatt ?: throw IllegalStateException("Not connected to BLE device")
        val service = gatt.getService(serviceUuid)
            ?: throw IllegalStateException("EVWatch BLE service not found")
        val char = service.getCharacteristic(UUID.fromString(BleConfig.CHAR_WIFI_LIST_UUID))
            ?: throw IllegalStateException("Wi-Fi list characteristic not found")

        // Subscribe to Wi-Fi list updates if characteristic supports NOTIFY, awaiting CCCD write first.
        if ((char.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) {
            runCatching { enableNotifications(gatt, char) }
        }

        val pendingNotify = CompletableDeferred<String>()
        wifiNotifyDeferred = pendingNotify

        val firstJson = readCharacteristicText(gatt, char)
        val firstList = runCatching { parseWifiNetworks(firstJson) }.getOrDefault(emptyList())
        if (firstList.isNotEmpty()) {
            wifiNotifyDeferred = null
            return firstList
        }

        // ESP32 may still be completing its async Wi-Fi scan; wait for notification or re-read once.
        val notifiedJson = withTimeoutOrNull(4_500L) { pendingNotify.await() }
        wifiNotifyDeferred = null
        if (notifiedJson != null) {
            val notifiedList = runCatching { parseWifiNetworks(notifiedJson) }.getOrDefault(emptyList())
            if (notifiedList.isNotEmpty()) return notifiedList
        }

        val retryJson = readCharacteristicText(gatt, char)
        return parseWifiNetworks(retryJson)
    }

    @SuppressLint("MissingPermission")
    override fun sendCredentials(
        ssid: String,
        password: String,
        deviceKey: String
    ): Flow<BleConnectionAck> = callbackFlow {
        val gatt = activeGatt
        val service = gatt?.getService(serviceUuid)
        val writeChar = service?.getCharacteristic(UUID.fromString(BleConfig.CHAR_CREDENTIALS_WRITE_UUID))
        val statusChar = service?.getCharacteristic(UUID.fromString(BleConfig.CHAR_STATUS_UUID))

        if (gatt == null || service == null) {
            close(IllegalStateException("EVWatch BLE service not found"))
            return@callbackFlow
        }
        if (writeChar == null || statusChar == null) {
            close(IllegalStateException("BLE characteristics unavailable"))
            return@callbackFlow
        }

        statusListener = { ack ->
            trySend(ack)
        }

        try {
            gattOpMutex.withLock {
                // Must await CCCD descriptor write BEFORE writing credentials to prevent GATT busy error.
                enableNotifications(gatt, statusChar)

                val payload = JSONObject().apply {
                    put("ssid", ssid)
                    put("password", password)
                    put("device_key", deviceKey)
                }.toString().toByteArray(Charsets.UTF_8)

                val deferred = CompletableDeferred<Unit>()
                writeDeferred = deferred

                val writeInitiated = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    gatt.writeCharacteristic(
                        writeChar,
                        payload,
                        BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                    ) == BluetoothStatusCodes.SUCCESS
                } else {
                    @Suppress("DEPRECATION")
                    writeChar.value = payload
                    @Suppress("DEPRECATION")
                    gatt.writeCharacteristic(writeChar)
                }

                if (!writeInitiated) {
                    writeDeferred = null
                    throw IllegalStateException("Failed to write Wi-Fi credentials")
                }

                withTimeout(10_000L) { deferred.await() }
            }
            trySend(BleConnectionAck.CONNECTING)
        } catch (t: Throwable) {
            close(t)
            return@callbackFlow
        }

        awaitClose {
            statusListener = null
        }
    }

    @SuppressLint("MissingPermission")
    override fun disconnect() {
        statusListener = null
        wifiNotifyDeferred = null
        characteristicReadDeferred = null
        writeDeferred = null
        descriptorWriteDeferred = null
        connectDeferred = null
        runCatching {
            activeGatt?.disconnect()
            activeGatt?.close()
        }
        activeGatt = null
    }

    private fun parseWifiNetworks(raw: String): List<WifiNetwork> {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return emptyList()
        val arr = if (trimmed.startsWith("[")) {
            JSONArray(trimmed)
        } else {
            JSONObject(trimmed).optJSONArray("networks") ?: JSONArray()
        }
        return buildList {
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                val ssid = item.optString("ssid").trim()
                if (ssid.isNotEmpty()) {
                    add(WifiNetwork(ssid = ssid, rssi = item.optInt("rssi", -70)))
                }
            }
        }.sortedByDescending { it.rssi }
    }

    private fun parseStatus(raw: String): BleConnectionAck? {
        val lower = raw.trim().lowercase()
        val statusText = if (lower.startsWith("{")) {
            runCatching { JSONObject(lower).optString("status") }.getOrDefault(lower)
        } else {
            lower
        }
        return when {
            statusText.contains("connected") -> BleConnectionAck.CONNECTED
            statusText.contains("failed") || statusText.contains("error") -> BleConnectionAck.FAILED
            statusText.contains("connecting") -> BleConnectionAck.CONNECTING
            else -> null
        }
    }
}
