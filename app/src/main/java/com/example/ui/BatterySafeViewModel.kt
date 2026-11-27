package com.example.ui

import android.app.Application
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.ble.AndroidBleProvisioner
import com.example.ble.BleProvisioner
import com.example.config.ThresholdsConfig
import com.example.data.DeviceCacheMeta
import com.example.data.FirebaseRepository
import com.example.data.FirebaseRestClient
import com.example.data.LocalReadingsCache
import com.example.data.PrefsStore
import com.example.i18n.AppLanguage
import com.example.model.AppScreen
import com.example.model.BleConnectionAck
import com.example.model.BleProvisionState
import com.example.model.BleScannedDevice
import com.example.model.ChartMetric
import com.example.model.Device
import com.example.model.Reading
import com.example.model.TimeRange
import com.example.model.WifiNetwork
import com.example.notifications.EmergencyNotifier
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class BatterySafeUiState(
    val isInitializing: Boolean = true,
    val language: AppLanguage = AppLanguage.VI,
    val unauthScreen: AppScreen = AppScreen.HOME,
    val authScreen: AppScreen = AppScreen.DASHBOARD,
    val currentUid: String? = null,
    val userEmail: String = "",
    // Auth & Forgot password UI feedback
    val authLoading: Boolean = false,
    val authError: String? = null,
    val resetPasswordLoading: Boolean = false,
    val resetPasswordSent: Boolean = false,
    val resetPasswordError: String? = null,
    // Devices & Telemetry
    val devices: List<Device> = emptyList(),
    val activeDevice: Device? = null,
    val latestReading: Reading? = null,
    val secondsSinceLastUpdate: Long? = null,
    val isDeviceOffline: Boolean = false,
    val isRealtimeConnected: Boolean = false,
    val backfillPercent: Int? = null,
    // Chart
    val selectedRange: TimeRange = TimeRange.HOUR,
    val selectedMetric: ChartMetric = ChartMetric.TVOC,
    val chartReadings: List<Reading> = emptyList(),
    val chartLoading: Boolean = false,
    // BLE provisioning
    val bleSupported: Boolean = true,
    val bleStep: BleProvisionState = BleProvisionState.IDLE,
    val scannedDevices: List<BleScannedDevice> = emptyList(),
    val selectedBleDevice: BleScannedDevice? = null,
    val wifiNetworks: List<WifiNetwork> = emptyList(),
    val selectedSsid: String = "",
    val bleError: String? = null,
    val canNavigateBackFromConnect: Boolean = false,
    // Settings feedback
    val cacheClearedNotice: Boolean = false
)

class BatterySafeViewModel(application: Application) : AndroidViewModel(application) {

    private val prefs = PrefsStore(application)
    private val repository = FirebaseRepository(application)
    private val cache = LocalReadingsCache(application)
    private val bleProvisioner: BleProvisioner = AndroidBleProvisioner(application)
    private val emergencyNotifier = EmergencyNotifier(application)

    private val _uiState = MutableStateFlow(
        BatterySafeUiState(
            bleSupported = bleProvisioner.isBleSupported()
        )
    )
    val uiState: StateFlow<BatterySafeUiState> = _uiState.asStateFlow()

    private var allCachedReadings: List<Reading> = emptyList()
    private var relativeTimerJob: Job? = null
    private var syncJob: Job? = null
    private var liveObserverJob: Job? = null
    private var waitFirstReadingJob: Job? = null
    private var isForeground: Boolean = true

    init {
        viewModelScope.launch {
            prefs.languageFlow.collect { lang ->
                _uiState.update { it.copy(language = lang) }
            }
        }
        viewModelScope.launch {
            cache.pruneExpiredAll()
        }
        startRelativeTimeTicker()
    }

    fun markInitializedUnauthenticated() {
        _uiState.update {
            it.copy(
                isInitializing = false,
                currentUid = null,
                userEmail = "",
                unauthScreen = AppScreen.HOME
            )
        }
    }

    fun openLoginFromHome() {
        _uiState.update {
            it.copy(
                unauthScreen = AppScreen.LOGIN,
                authError = null,
                resetPasswordSent = false,
                resetPasswordError = null
            )
        }
    }

    fun backToHomeFromLogin() {
        _uiState.update {
            it.copy(
                unauthScreen = AppScreen.HOME,
                authError = null,
                resetPasswordSent = false,
                resetPasswordError = null
            )
        }
    }

    fun setAuthLoading(loading: Boolean, error: String? = null) {
        _uiState.update { it.copy(authLoading = loading, authError = error) }
    }

    fun sendPasswordResetEmail(rawEmail: String) {
        val cleaned = rawEmail.trim()
        val lang = _uiState.value.language
        val strings = com.example.i18n.stringsFor(lang)
        if (!cleaned.contains("@") || cleaned.length < 5) {
            _uiState.update {
                it.copy(
                    resetPasswordSent = false,
                    resetPasswordError = strings.resetInvalidEmail
                )
            }
            return
        }

        viewModelScope.launch {
            _uiState.update {
                it.copy(
                    resetPasswordLoading = true,
                    resetPasswordSent = false,
                    resetPasswordError = null
                )
            }
            val result = repository.sendPasswordResetEmail(cleaned)
            result.fold(
                onSuccess = {
                    _uiState.update {
                        it.copy(
                            resetPasswordLoading = false,
                            resetPasswordSent = true,
                            resetPasswordError = null
                        )
                    }
                },
                onFailure = { err ->
                    _uiState.update {
                        it.copy(
                            resetPasswordLoading = false,
                            resetPasswordSent = false,
                            resetPasswordError = err.localizedMessage ?: "Reset email failed"
                        )
                    }
                }
            )
        }
    }

    fun clearResetPasswordFeedback() {
        _uiState.update {
            it.copy(resetPasswordSent = false, resetPasswordError = null)
        }
    }

    fun onUserAuthenticated(uid: String, email: String) {
        if (uid.isBlank()) return
        if (_uiState.value.currentUid == uid && !_uiState.value.isInitializing) return

        syncJob?.cancel()
        liveObserverJob?.cancel()
        waitFirstReadingJob?.cancel()
        allCachedReadings = emptyList()

        _uiState.update {
            it.copy(
                isInitializing = true,
                currentUid = uid,
                userEmail = email,
                authLoading = false,
                authError = null,
                latestReading = null,
                chartReadings = emptyList()
            )
        }

        viewModelScope.launch {
            try {
                val devices = repository.fetchDevices(uid)
                val savedDeviceId = prefs.activeDeviceIdFlow.first()
                val selected = devices.firstOrNull { it.deviceId == savedDeviceId } ?: devices.firstOrNull()

                if (selected == null) {
                    _uiState.update {
                        it.copy(
                            isInitializing = false,
                            devices = emptyList(),
                            activeDevice = null,
                            authScreen = AppScreen.CONNECT_DEVICE,
                            canNavigateBackFromConnect = false,
                            bleSupported = bleProvisioner.isBleSupported()
                        )
                    }
                } else {
                    prefs.setActiveDeviceId(selected.deviceId)
                    _uiState.update {
                        it.copy(
                            isInitializing = false,
                            devices = devices,
                            activeDevice = selected,
                            authScreen = AppScreen.DASHBOARD,
                            canNavigateBackFromConnect = true
                        )
                    }
                    startTelemetryForDevice(uid, selected)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                Log.e("BatterySafeVM", "Failed loading devices", t)
                _uiState.update {
                    it.copy(
                        isInitializing = false,
                        authScreen = AppScreen.CONNECT_DEVICE,
                        authError = t.localizedMessage
                    )
                }
            }
        }
    }

    private fun startRelativeTimeTicker() {
        relativeTimerJob?.cancel()
        relativeTimerJob = viewModelScope.launch {
            while (isActive) {
                val latest = _uiState.value.latestReading
                if (latest != null) {
                    val diffSec = ((System.currentTimeMillis() - latest.tsEpochMs) / 1000L).coerceAtLeast(0L)
                    _uiState.update {
                        it.copy(
                            secondsSinceLastUpdate = diffSec,
                            isDeviceOffline = diffSec > ThresholdsConfig.OFFLINE_TIMEOUT_SECONDS
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(secondsSinceLastUpdate = null, isDeviceOffline = false)
                    }
                }
                delay(1_000L)
            }
        }
    }

    fun setForegroundActive(foreground: Boolean) {
        if (isForeground == foreground) return
        isForeground = foreground
        val uid = _uiState.value.currentUid ?: return
        val device = _uiState.value.activeDevice ?: return
        if (!foreground) {
            liveObserverJob?.cancel()
            _uiState.update { it.copy(isRealtimeConnected = false) }
        } else {
            viewModelScope.launch {
                syncIncremental(uid, device)
                startCurrentHourLiveObserver(uid, device)
            }
        }
    }

    fun setLanguage(lang: AppLanguage) {
        viewModelScope.launch {
            prefs.setLanguage(lang)
        }
    }

    fun selectActiveDevice(device: Device) {
        val uid = _uiState.value.currentUid ?: return
        viewModelScope.launch {
            prefs.setActiveDeviceId(device.deviceId)
            _uiState.update {
                it.copy(
                    activeDevice = device,
                    latestReading = null,
                    chartReadings = emptyList(),
                    authScreen = AppScreen.DASHBOARD
                )
            }
            startTelemetryForDevice(uid, device)
        }
    }

    private suspend fun recomputeAndPublishReadings(readings: List<Reading>, deviceName: String) {
        allCachedReadings = readings
        val latest = readings.lastOrNull()
        if (latest != null) {
            emergencyNotifier.notifyIfEmergency(deviceName, latest, _uiState.value.language)
        }
        val range = _uiState.value.selectedRange
        val computed = withContext(Dispatchers.Default) {
            FirebaseRestClient.computeChartSeries(readings, range)
        }
        _uiState.update {
            it.copy(
                latestReading = latest,
                chartReadings = computed,
                chartLoading = false
            )
        }
    }

    private fun startTelemetryForDevice(uid: String, device: Device) {
        syncJob?.cancel()
        liveObserverJob?.cancel()

        syncJob = viewModelScope.launch {
            _uiState.update { it.copy(chartLoading = true, backfillPercent = null) }
            val cached = cache.getReadings(device.deviceId)
            val meta = cache.getMeta(device.deviceId)
            if (cached.isNotEmpty()) {
                recomputeAndPublishReadings(cached, device.name)
            }

            val nowHour = FirebaseRestClient.currentUtcHourStartSec()
            val fourteenDaysAgoHour = nowHour - LocalReadingsCache.RETENTION_SECONDS
            val last24hHour = nowHour - 24L * 3600L

            if (cached.isNotEmpty() && meta?.hasFullHistory == true) {
                syncIncremental(uid, device)
                startCurrentHourLiveObserver(uid, device)
                return@launch
            }

            // First load: fetch last 24h first
            var newestStart = 0L
            runCatching {
                val (recent, newest) = repository.fetchHoursWindow(
                    uid = uid,
                    deviceId = device.deviceId,
                    minStartSec = last24hHour
                )
                newestStart = newest
                val merged = cache.upsertReadings(device.deviceId, recent)
                recomputeAndPublishReadings(merged, device.name)
            }

            // Backfill remaining 14 days in 3-day chunks
            val chunkSeconds = 3L * 86400L
            val totalSpan = (last24hHour - fourteenDaysAgoHour).coerceAtLeast(1L)
            var cursorStart = fourteenDaysAgoHour
            _uiState.update { it.copy(backfillPercent = 5) }

            while (isActive && cursorStart < last24hHour) {
                val chunkEnd = minOf(last24hHour, cursorStart + chunkSeconds)
                runCatching {
                    val (chunkRows, _) = repository.fetchHoursWindow(
                        uid = uid,
                        deviceId = device.deviceId,
                        minStartSec = cursorStart,
                        maxStartExclusiveSec = chunkEnd
                    )
                    if (chunkRows.isNotEmpty()) {
                        val merged = cache.upsertReadings(device.deviceId, chunkRows)
                        recomputeAndPublishReadings(merged, device.name)
                    }
                }
                cursorStart = chunkEnd
                val pct = (((cursorStart - fourteenDaysAgoHour).toDouble() / totalSpan) * 100.0)
                    .toInt()
                    .coerceIn(0, 100)
                _uiState.update { it.copy(backfillPercent = pct) }
            }

            cache.setMeta(
                device.deviceId,
                DeviceCacheMeta(
                    newestHourStart = maxOf(newestStart, nowHour),
                    hasFullHistory = true
                )
            )
            _uiState.update { it.copy(backfillPercent = null, chartLoading = false) }
            startCurrentHourLiveObserver(uid, device)
        }
    }

    private suspend fun syncIncremental(uid: String, device: Device) {
        val meta = cache.getMeta(device.deviceId)
        val nowHour = FirebaseRestClient.currentUtcHourStartSec()
        val startFrom = if (meta != null && meta.newestHourStart > 0L) {
            minOf(meta.newestHourStart, nowHour - 3600L)
        } else {
            nowHour - 24L * 3600L
        }

        runCatching {
            val (rows, newestStart) = repository.fetchHoursWindow(
                uid = uid,
                deviceId = device.deviceId,
                minStartSec = startFrom
            )
            val merged = cache.upsertReadings(device.deviceId, rows)
            cache.setMeta(
                device.deviceId,
                DeviceCacheMeta(
                    newestHourStart = maxOf(meta?.newestHourStart ?: 0L, newestStart, nowHour),
                    hasFullHistory = meta?.hasFullHistory ?: false
                )
            )
            recomputeAndPublishReadings(merged, device.name)
        }
    }

    private fun startCurrentHourLiveObserver(uid: String, device: Device) {
        liveObserverJob?.cancel()
        if (!isForeground || uid.isBlank()) return
        liveObserverJob = viewModelScope.launch {
            while (isActive && isForeground) {
                val hourStart = FirebaseRestClient.currentUtcHourStartSec()
                val hourDocId = FirebaseRestClient.formatUtcHourDocId(hourStart)
                val nextHourMs = (hourStart + 3600L) * 1000L

                val hourRolloverWatcher = launch {
                    val waitMs = (nextHourMs - System.currentTimeMillis() + 1_500L).coerceAtLeast(1_000L)
                    delay(waitMs)
                }

                val streamJob = launch {
                    repository.observeCurrentHourReadings(uid, device.deviceId, hourDocId)
                        .catch { error ->
                            if (error is CancellationException) throw error
                            _uiState.update { it.copy(isRealtimeConnected = false) }
                        }
                        .collect { rows ->
                            _uiState.update { it.copy(isRealtimeConnected = true) }
                            if (rows.isNotEmpty()) {
                                val merged = cache.upsertReadings(device.deviceId, rows)
                                recomputeAndPublishReadings(merged, device.name)
                            }
                        }
                }

                hourRolloverWatcher.join()
                streamJob.cancel()
            }
        }
    }

    fun selectTimeRange(range: TimeRange) {
        if (_uiState.value.selectedRange == range) return
        _uiState.update { it.copy(selectedRange = range) }
        viewModelScope.launch {
            val computed = withContext(Dispatchers.Default) {
                FirebaseRestClient.computeChartSeries(allCachedReadings, range)
            }
            _uiState.update { it.copy(chartReadings = computed) }
        }
    }

    fun selectChartMetric(metric: ChartMetric) {
        _uiState.update { it.copy(selectedMetric = metric) }
    }

    fun refreshDashboard() {
        val uid = _uiState.value.currentUid ?: return
        val device = _uiState.value.activeDevice ?: return
        viewModelScope.launch {
            syncIncremental(uid, device)
        }
    }

    // Navigation
    fun openSettings() {
        _uiState.update { it.copy(authScreen = AppScreen.SETTINGS, cacheClearedNotice = false) }
    }

    fun openConnectDevice() {
        _uiState.update {
            it.copy(
                authScreen = AppScreen.CONNECT_DEVICE,
                bleSupported = bleProvisioner.isBleSupported(),
                bleStep = BleProvisionState.IDLE,
                scannedDevices = emptyList(),
                selectedBleDevice = null,
                wifiNetworks = emptyList(),
                selectedSsid = "",
                bleError = null,
                canNavigateBackFromConnect = _uiState.value.activeDevice != null
            )
        }
    }

    fun navigateBack() {
        when (_uiState.value.authScreen) {
            AppScreen.SETTINGS -> {
                if (_uiState.value.activeDevice != null) {
                    _uiState.update { it.copy(authScreen = AppScreen.DASHBOARD) }
                } else {
                    _uiState.update { it.copy(authScreen = AppScreen.CONNECT_DEVICE) }
                }
            }
            AppScreen.CONNECT_DEVICE -> {
                bleProvisioner.disconnect()
                waitFirstReadingJob?.cancel()
                if (_uiState.value.activeDevice != null) {
                    _uiState.update { it.copy(authScreen = AppScreen.DASHBOARD) }
                }
            }
            else -> Unit
        }
    }

    fun removeDevice(deviceId: String) {
        val uid = _uiState.value.currentUid ?: return
        viewModelScope.launch {
            val res = repository.removeDevice(deviceId)
            if (res.isSuccess) {
                cache.clearDevice(deviceId)
                val remaining = _uiState.value.devices.filterNot { it.deviceId == deviceId }
                val nextActive = if (_uiState.value.activeDevice?.deviceId == deviceId) {
                    remaining.firstOrNull()
                } else {
                    _uiState.value.activeDevice
                }
                prefs.setActiveDeviceId(nextActive?.deviceId)
                _uiState.update {
                    it.copy(
                        devices = remaining,
                        activeDevice = nextActive
                    )
                }
                if (nextActive != null) {
                    startTelemetryForDevice(uid, nextActive)
                } else {
                    syncJob?.cancel()
                    liveObserverJob?.cancel()
                }
            }
        }
    }

    fun clearLocalCache() {
        viewModelScope.launch {
            cache.clearAll()
            allCachedReadings = emptyList()
            _uiState.update {
                it.copy(
                    latestReading = null,
                    chartReadings = emptyList(),
                    cacheClearedNotice = true
                )
            }
        }
    }

    // BLE Provisioning Flow
    fun startBleScan() {
        _uiState.update {
            it.copy(
                bleSupported = bleProvisioner.isBleSupported(),
                bleStep = BleProvisionState.SCANNING,
                scannedDevices = emptyList(),
                bleError = null
            )
        }
        viewModelScope.launch {
            try {
                val found = bleProvisioner.scan()
                if (found.isEmpty()) {
                    _uiState.update {
                        it.copy(
                            bleStep = BleProvisionState.ERROR,
                            bleError = com.example.i18n.stringsFor(it.language).noDevicesFound
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(
                            bleStep = BleProvisionState.DEVICE_FOUND,
                            scannedDevices = found
                        )
                    }
                }
            } catch (t: Throwable) {
                _uiState.update {
                    it.copy(bleStep = BleProvisionState.ERROR, bleError = t.message ?: "Scan error")
                }
            }
        }
    }

    fun selectBleDevice(device: BleScannedDevice) {
        _uiState.update {
            it.copy(
                selectedBleDevice = device,
                bleStep = BleProvisionState.LOADING_WIFI,
                bleError = null
            )
        }
        viewModelScope.launch {
            try {
                bleProvisioner.connect(device.id)
                val networks = bleProvisioner.readWifiList()
                _uiState.update {
                    it.copy(
                        wifiNetworks = networks,
                        bleStep = BleProvisionState.CHOOSE_NETWORK
                    )
                }
            } catch (t: Throwable) {
                _uiState.update {
                    it.copy(bleStep = BleProvisionState.ERROR, bleError = t.message ?: "BLE error")
                }
            }
        }
    }

    fun chooseSsid(ssid: String) {
        _uiState.update {
            it.copy(
                selectedSsid = ssid,
                bleStep = BleProvisionState.ENTERING_PASSWORD,
                bleError = null
            )
        }
    }

    fun backToWifiList() {
        _uiState.update { it.copy(bleStep = BleProvisionState.CHOOSE_NETWORK, bleError = null) }
    }

    fun sendWifiCredentials(ssid: String, password: String, deviceName: String) {
        val uid = _uiState.value.currentUid ?: return
        val bleDevice = _uiState.value.selectedBleDevice ?: return
        val cleanSsid = ssid.trim()
        if (cleanSsid.isEmpty()) return

        val rawDeviceId = bleDevice.name.ifBlank { bleDevice.id }.trim()
        _uiState.update { it.copy(bleStep = BleProvisionState.CONNECTING, bleError = null) }

        viewModelScope.launch {
            try {
                val claimed = repository.claimDevice(
                    deviceId = rawDeviceId,
                    name = deviceName
                )
                var connected = false
                bleProvisioner.sendCredentials(cleanSsid, password, claimed.deviceKey).collect { ack ->
                    when (ack) {
                        BleConnectionAck.CONNECTING -> {
                            _uiState.update { it.copy(bleStep = BleProvisionState.CONNECTING) }
                        }
                        BleConnectionAck.CONNECTED -> {
                            if (!connected) {
                                connected = true
                                finishPairingAndWaitFirstReading(
                                    uid = uid,
                                    claimedDevice = Device(
                                        id = claimed.deviceId,
                                        userId = uid,
                                        deviceId = claimed.deviceId,
                                        name = claimed.name,
                                        createdAt = ""
                                    )
                                )
                            }
                        }
                        BleConnectionAck.FAILED -> {
                            _uiState.update {
                                it.copy(
                                    bleStep = BleProvisionState.ERROR,
                                    bleError = "ESP32 could not join Wi-Fi \"$cleanSsid\"."
                                )
                            }
                        }
                    }
                }
            } catch (t: Throwable) {
                _uiState.update {
                    it.copy(bleStep = BleProvisionState.ERROR, bleError = t.message ?: "Provisioning error")
                }
            }
        }
    }

    private fun finishPairingAndWaitFirstReading(
        uid: String,
        claimedDevice: Device
    ) {
        waitFirstReadingJob?.cancel()
        waitFirstReadingJob = viewModelScope.launch {
            try {
                prefs.setActiveDeviceId(claimedDevice.deviceId)
                val allDevices = (_uiState.value.devices.filterNot { it.deviceId == claimedDevice.deviceId } + claimedDevice)

                _uiState.update {
                    it.copy(
                        devices = allDevices,
                        activeDevice = claimedDevice,
                        bleStep = BleProvisionState.WAITING_FIRST_READING
                    )
                }

                var firstReading: Reading? = null
                val startMs = System.currentTimeMillis()
                while (firstReading == null && isActive) {
                    val hourStart = FirebaseRestClient.currentUtcHourStartSec()
                    val (rows, _) = runCatching {
                        repository.fetchHoursWindow(
                            uid = uid,
                            deviceId = claimedDevice.deviceId,
                            minStartSec = hourStart
                        )
                    }.getOrDefault(emptyList<Reading>() to 0L)

                    if (rows.isNotEmpty()) {
                        firstReading = rows.last()
                        cache.upsertReadings(claimedDevice.deviceId, rows)
                        break
                    }
                    if (System.currentTimeMillis() - startMs > 120_000L) break
                    delay(3_000L)
                }

                bleProvisioner.disconnect()
                _uiState.update {
                    it.copy(
                        bleStep = BleProvisionState.SUCCESS,
                        latestReading = firstReading,
                        authScreen = AppScreen.DASHBOARD
                    )
                }
                startTelemetryForDevice(uid, claimedDevice)
            } catch (t: Throwable) {
                _uiState.update {
                    it.copy(
                        bleStep = BleProvisionState.ERROR,
                        bleError = t.message ?: "Failed to save device"
                    )
                }
            }
        }
    }

    fun retryBle() {
        bleProvisioner.disconnect()
        waitFirstReadingJob?.cancel()
        _uiState.update {
            it.copy(
                bleStep = BleProvisionState.IDLE,
                bleError = null
            )
        }
    }

    suspend fun cleanupBeforeSignOut() {
        withContext(NonCancellable) {
            syncJob?.cancel()
            liveObserverJob?.cancel()
            waitFirstReadingJob?.cancel()
            bleProvisioner.disconnect()
            allCachedReadings = emptyList()
            prefs.setActiveDeviceId(null)
            _uiState.update {
                BatterySafeUiState(
                    isInitializing = false,
                    language = it.language,
                    unauthScreen = AppScreen.HOME,
                    bleSupported = bleProvisioner.isBleSupported()
                )
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        syncJob?.cancel()
        liveObserverJob?.cancel()
        bleProvisioner.disconnect()
    }
}
