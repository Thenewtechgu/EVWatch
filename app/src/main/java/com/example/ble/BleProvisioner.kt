package com.example.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import com.example.config.BleConfig
import com.example.model.BleConnectionAck
import com.example.model.BleScannedDevice
import com.example.model.WifiNetwork
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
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
    suspend fun scan(timeoutMs: Long = 8000L): List<BleScannedDevice>
    suspend fun connect(deviceId: String)
    suspend fun readWifiList(): List<WifiNetwork>
    fun sendCredentials(ssid: String, password: String, deviceKey: String): Flow<BleConnectionAck>
    fun disconnect()
}

class AndroidBleProvisioner(private val context: Context) : BleProvisioner {

    private val bluetoothManager: BluetoothManager?
        get() = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager

    private val bluetoothAdapter: BluetoothAdapter?
        get() = bluetoothManager?.adapter

    private val discoveredDevices = ConcurrentHashMap<String, BluetoothDevice>()
    private var activeGatt: BluetoothGatt? = null
    private var connectDeferred: CompletableDeferred<Unit>? = null
    private var readWifiDeferred: CompletableDeferred<String>? = null
    private var writeDeferred: CompletableDeferred<Unit>? = null
    private var statusListener: ((BleConnectionAck) -> Unit)? = null

    override fun isBleSupported(): Boolean {
        val adapter = bluetoothAdapter ?: return false
        return adapter.isEnabled && adapter.bluetoothLeScanner != null
    }

    @SuppressLint("MissingPermission")
    override suspend fun scan(timeoutMs: Long): List<BleScannedDevice> = withContext(Dispatchers.IO) {
        val scanner = bluetoothAdapter?.bluetoothLeScanner
            ?: throw IllegalStateException("Bluetooth LE scanner unavailable")

        discoveredDevices.clear()
        val results = ConcurrentHashMap<String, BleScannedDevice>()

        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val dev = result.device ?: return
                val name = dev.name ?: result.scanRecord?.deviceName ?: return
                discoveredDevices[dev.address] = dev
                results[dev.address] = BleScannedDevice(
                    id = dev.address,
                    name = name,
                    rssi = result.rssi
                )
            }
        }

        val filters = listOf(
            ScanFilter.Builder()
                .setServiceUuid(ParcelUuid(UUID.fromString(BleConfig.SERVICE_UUID)))
                .build()
        )
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()

        // Try filtered scan first; if no ESP32 advertises the service UUID in adv packet,
        // fallback to unfiltered named BLE scan.
        scanner.startScan(filters, settings, callback)
        delay(timeoutMs / 2)
        if (results.isEmpty()) {
            scanner.stopScan(callback)
            scanner.startScan(null, settings, callback)
            delay(timeoutMs / 2)
        } else {
            delay(timeoutMs / 2)
        }
        scanner.stopScan(callback)

        results.values.sortedByDescending { it.rssi }
    }

    @SuppressLint("MissingPermission")
    override suspend fun connect(deviceId: String) {
        val device = discoveredDevices[deviceId]
            ?: bluetoothAdapter?.getRemoteDevice(deviceId)
            ?: throw IllegalStateException("Device not found: $deviceId")

        disconnect()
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
                    gatt.discoverServices()
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    connectDeferred?.completeExceptionally(IllegalStateException("Disconnected"))
                }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    connectDeferred?.complete(Unit)
                } else {
                    connectDeferred?.completeExceptionally(
                        IllegalStateException("Service discovery failed (status=$status)")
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
                handleCharacteristicRead(characteristic.uuid, bytes, status)
            }

            override fun onCharacteristicRead(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray,
                status: Int
            ) {
                handleCharacteristicRead(characteristic.uuid, value, status)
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

        activeGatt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
        } else {
            device.connectGatt(context, false, gattCallback)
        }

        withTimeout(15_000L) {
            deferred.await()
        }
    }

    private fun handleCharacteristicRead(uuid: UUID, value: ByteArray, status: Int) {
        val text = value.toString(Charsets.UTF_8)
        if (uuid == UUID.fromString(BleConfig.CHAR_WIFI_LIST_UUID)) {
            if (status == BluetoothGatt.GATT_SUCCESS) {
                readWifiDeferred?.complete(text)
            } else {
                readWifiDeferred?.completeExceptionally(
                    IllegalStateException("Failed to read Wi-Fi list (status=$status)")
                )
            }
        } else if (uuid == UUID.fromString(BleConfig.CHAR_STATUS_UUID) && status == BluetoothGatt.GATT_SUCCESS) {
            parseStatus(text)?.let { statusListener?.invoke(it) }
        }
    }

    private fun handleCharacteristicChanged(uuid: UUID, value: ByteArray) {
        if (uuid == UUID.fromString(BleConfig.CHAR_STATUS_UUID)) {
            parseStatus(value.toString(Charsets.UTF_8))?.let { statusListener?.invoke(it) }
        }
    }

    @SuppressLint("MissingPermission")
    override suspend fun readWifiList(): List<WifiNetwork> {
        val gatt = activeGatt ?: throw IllegalStateException("Not connected to BLE device")
        val service = gatt.getService(UUID.fromString(BleConfig.SERVICE_UUID))
            ?: throw IllegalStateException("BatterySafe BLE service not found")
        val char = service.getCharacteristic(UUID.fromString(BleConfig.CHAR_WIFI_LIST_UUID))
            ?: throw IllegalStateException("Wi-Fi list characteristic not found")

        val deferred = CompletableDeferred<String>()
        readWifiDeferred = deferred
        if (!gatt.readCharacteristic(char)) {
            throw IllegalStateException("Unable to initiate Wi-Fi list read")
        }

        val jsonText = withTimeout(10_000L) { deferred.await() }
        return parseWifiNetworks(jsonText)
    }

    @SuppressLint("MissingPermission")
    override fun sendCredentials(
        ssid: String,
        password: String,
        deviceKey: String
    ): Flow<BleConnectionAck> = callbackFlow {
        val gatt = activeGatt
        val service = gatt?.getService(UUID.fromString(BleConfig.SERVICE_UUID))
        val writeChar = service?.getCharacteristic(UUID.fromString(BleConfig.CHAR_CREDENTIALS_WRITE_UUID))
        val statusChar = service?.getCharacteristic(UUID.fromString(BleConfig.CHAR_STATUS_UUID))

        if (gatt == null || writeChar == null || statusChar == null) {
            close(IllegalStateException("BLE characteristics unavailable"))
            return@callbackFlow
        }

        statusListener = { ack ->
            trySend(ack)
        }

        // Subscribe to status notifications
        gatt.setCharacteristicNotification(statusChar, true)
        statusChar.getDescriptor(UUID.fromString(BleConfig.CLIENT_CHAR_CONFIG_UUID))?.let { desc ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeDescriptor(desc, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
            } else {
                @Suppress("DEPRECATION")
                desc.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                @Suppress("DEPRECATION")
                gatt.writeDescriptor(desc)
            }
        }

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
            ) == BluetoothGatt.GATT_SUCCESS
        } else {
            @Suppress("DEPRECATION")
            writeChar.value = payload
            @Suppress("DEPRECATION")
            gatt.writeCharacteristic(writeChar)
        }

        if (!writeInitiated) {
            close(IllegalStateException("Failed to write Wi-Fi credentials"))
            return@callbackFlow
        }

        try {
            withTimeout(10_000L) { deferred.await() }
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
        activeGatt?.disconnect()
        activeGatt?.close()
        activeGatt = null
    }

    private fun parseWifiNetworks(raw: String): List<WifiNetwork> {
        val trimmed = raw.trim()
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
