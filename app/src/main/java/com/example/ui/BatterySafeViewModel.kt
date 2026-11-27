package com.example.ui

import android.app.Activity
import android.app.Application
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.ble.AndroidBleProvisioner
import com.example.ble.BleProvisioner
import com.example.ble.BleScanFailedException
import com.example.ble.BluetoothDisabledException
import com.example.data.AppPreferences
import com.example.data.DeviceCacheMeta
import com.example.data.LocalReadingsCache
import com.example.data.PrefsStore
import com.example.data.SupabaseRepository
import com.example.data.SupabaseRestClient
import com.example.data.awaitResult
import com.example.i18n.AppLanguage
import com.example.i18n.AppStrings
import com.example.i18n.stringsFor
import com.example.model.AppScreen
import com.example.model.BleConnectionAck
import com.example.model.BleProvisionState
import com.example.model.BleScannedDevice
import com.example.model.ChartMetric
import com.example.model.ChargingStatus
import com.example.model.DeviceConnection
import com.example.model.SensorSnapshot
import com.example.model.toDeviceConnection
import com.example.model.Device
import com.example.model.Reading
import com.example.model.TimeRange
import com.example.model.WifiNetwork
import com.example.notifications.EmergencyNotifier
import com.google.firebase.Firebase
import com.google.firebase.FirebaseException
import com.google.firebase.auth.EmailAuthProvider
import com.google.firebase.auth.FirebaseAuthInvalidCredentialsException
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.UserProfileChangeRequest
import com.google.firebase.auth.PhoneAuthCredential
import com.google.firebase.auth.PhoneAuthOptions
import com.google.firebase.auth.PhoneAuthProvider
import com.google.firebase.auth.auth
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class ChargingUiState(
    val deviceId: String,
    val status: ChargingStatus? = null,
    val connection: DeviceConnection? = null,
    val sensorSnapshot: SensorSnapshot? = null,
    val sending: Boolean = false,
    val commandFailed: Boolean = false
)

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
    val phoneCodeSentTo: String? = null,
    val resetPasswordLoading: Boolean = false,
    val resetPasswordSent: Boolean = false,
    val resetPasswordError: String? = null,
    // Devices & Telemetry
    val devices: List<Device> = emptyList(),
    val activeDevice: Device? = null,
    val charging: ChargingUiState? = null,
    val latestReading: Reading? = null,
    val secondsSinceLastUpdate: Long? = null,
    val currentEpochSec: Long = System.currentTimeMillis() / 1000L,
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
    val wifiChangeDevice: Device? = null,
    val wifiNetworks: List<WifiNetwork> = emptyList(),
    val selectedSsid: String = "",
    val bleError: String? = null,
    // Settings feedback
    val cacheClearedNotice: Boolean = false,
    val preferences: AppPreferences = AppPreferences(),
    val accountDisplayName: String = "",
    val accountEmail: String = "",
    val settingsBusy: Boolean = false,
    val settingsMessage: String? = null
)

class BatterySafeViewModel(application: Application) : AndroidViewModel(application) {

    private var preferencesLoaded = false
    private val prefs = PrefsStore(application)
    private val repository = SupabaseRepository()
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
    private var provisioningJob: Job? = null
    private var chargingRevision = 0
    private var phoneRequestId = 0
    private var pendingPhoneNumber: String? = null
    private var phoneVerificationId: String? = null
    private var phoneSignInJob: Job? = null
    private var isForeground: Boolean = true

    init {
        viewModelScope.launch {
            prefs.preferencesFlow.collect { preferences ->
                preferencesLoaded = true
                _uiState.update { it.copy(preferences = preferences) }
            }
        }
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
        cancelPhoneVerification()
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

    fun sendPhoneCode(activity: Activity, rawNumber: String) {
        if (_uiState.value.authLoading) return
        val input = rawNumber.filterNot { it.isWhitespace() || it in "-()" }
        val number = when {
            input.matches(Regex("0[1-9][0-9]{8}")) -> "+84" + input.drop(1)
            input.matches(Regex("[1-9][0-9]{8}")) -> "+84$input"
            input.matches(Regex("84[1-9][0-9]{8}")) -> "+$input"
            else -> input
        }
        if (!Regex("""\+[1-9][0-9]{6,14}""").matches(number)) {
            setAuthLoading(false, stringsFor(_uiState.value.language).invalidPhoneNumber)
            return
        }

        cancelPhoneVerification()
        pendingPhoneNumber = number
        setAuthLoading(true)
        resumePhoneVerification(activity)
    }

    fun resumePhoneVerification(activity: Activity) {
        val number = pendingPhoneNumber ?: return
        val requestId = phoneRequestId
        val auth = Firebase.auth
        auth.setLanguageCode(_uiState.value.language.code)
        val callbacks = object : PhoneAuthProvider.OnVerificationStateChangedCallbacks() {
            override fun onVerificationCompleted(credential: PhoneAuthCredential) {
                if (requestId == phoneRequestId) signInWithPhoneCredential(credential)
            }

            override fun onVerificationFailed(error: FirebaseException) {
                if (requestId != phoneRequestId || phoneSignInJob?.isActive == true) return
                cancelPhoneVerification()
                setAuthLoading(false, error.localizedMessage ?: stringsFor(_uiState.value.language).phoneAuthError)
            }

            override fun onCodeSent(id: String, token: PhoneAuthProvider.ForceResendingToken) {
                showPhoneCodeEntry(requestId, number, id)
            }

            override fun onCodeAutoRetrievalTimeOut(id: String) {
                showPhoneCodeEntry(requestId, number, id)
            }
        }
        PhoneAuthProvider.verifyPhoneNumber(
            PhoneAuthOptions.newBuilder(auth)
                .setPhoneNumber(number)
                .setTimeout(60L, TimeUnit.SECONDS)
                .setActivity(activity)
                .setCallbacks(callbacks)
                .build()
        )
    }

    private fun showPhoneCodeEntry(requestId: Int, number: String, verificationId: String) {
        if (requestId != phoneRequestId) return
        pendingPhoneNumber = null
        phoneVerificationId = verificationId
        val submitting = phoneSignInJob?.isActive == true
        _uiState.update {
            if (it.phoneCodeSentTo == number) it
            else it.copy(phoneCodeSentTo = number, authLoading = submitting, authError = null)
        }
    }

    fun verifyPhoneCode(code: String) {
        val verificationId = phoneVerificationId ?: return
        if (_uiState.value.authLoading || !Regex("[0-9]{6}").matches(code)) return
        signInWithPhoneCredential(PhoneAuthProvider.getCredential(verificationId, code))
    }

    fun cancelPhoneVerification() {
        phoneRequestId++
        pendingPhoneNumber = null
        phoneVerificationId = null
        phoneSignInJob?.cancel()
        _uiState.update { it.copy(phoneCodeSentTo = null, authLoading = false, authError = null) }
    }

    private fun signInWithPhoneCredential(credential: PhoneAuthCredential) {
        if (phoneSignInJob?.isActive == true) return
        pendingPhoneNumber = null
        setAuthLoading(true)
        phoneSignInJob = viewModelScope.launch {
            try {
                Firebase.auth.signInWithCredential(credential).awaitResult()
                phoneRequestId++
                phoneVerificationId = null
                _uiState.update { it.copy(phoneCodeSentTo = null, authLoading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val strings = stringsFor(_uiState.value.language)
                val message = if (e is FirebaseAuthInvalidCredentialsException) {
                    strings.invalidPhoneCode
                } else {
                    e.localizedMessage ?: strings.phoneAuthError
                }
                setAuthLoading(false, message)
            }
        }
    }

    fun signInWithEmail(email: String, password: String) {
        if (_uiState.value.authLoading || email.isBlank() || password.isEmpty()) return
        setAuthLoading(true)
        viewModelScope.launch {
            try {
                Firebase.auth.signInWithEmailAndPassword(email.trim(), password).awaitResult()
                setAuthLoading(false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                setAuthLoading(false, stringsFor(_uiState.value.language).emailSignInFailed)
            }
        }
    }

    fun sendPasswordResetEmail(rawEmail: String) {
        val cleaned = rawEmail.trim()
        val lang = _uiState.value.language
        val strings = stringsFor(lang)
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
        provisioningJob?.cancel()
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
                            authScreen = AppScreen.DASHBOARD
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
                val now = System.currentTimeMillis()
                val elapsed = SystemClock.elapsedRealtime()
                _uiState.update { state ->
                    val age = state.latestReading?.let { reading ->
                        ((now - reading.tsEpochMs) / 1000L).coerceAtLeast(0L)
                    }
                    val charging = state.charging
                    val expired = charging?.connection?.isFreshAt(elapsed) == false
                    state.copy(
                        secondsSinceLastUpdate = age,
                        currentEpochSec = now / 1000L,
                        charging = if (expired) charging.copy(status = null, connection = null) else charging
                    )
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
        } else {
            viewModelScope.launch {
                syncIncremental(uid, device)
                startCurrentHourLiveObserver(uid, device)
            }
        }
    }

    fun setLanguage(lang: AppLanguage) {
        _uiState.update { it.copy(language = lang) }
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
        if (latest != null && preferencesLoaded && _uiState.value.preferences.alertsEnabled) {
            emergencyNotifier.notifyIfEmergency(deviceName, latest, _uiState.value.language)
        }
        val range = _uiState.value.selectedRange
        val computed = withContext(Dispatchers.Default) {
            SupabaseRestClient.computeChartSeries(readings, range)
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

            val nowSec = System.currentTimeMillis() / 1000L
            val sinceSec = if (cached.isNotEmpty() && meta?.hasFullHistory == true) {
                cached.last().tsEpochSec
            } else {
                nowSec - LocalReadingsCache.RETENTION_SECONDS
            }

            runCatching {
                val rows = repository.fetchReadingsSince(
                    uid = uid,
                    deviceId = device.deviceId,
                    sinceEpochSec = sinceSec
                )
                val merged = if (rows.isNotEmpty()) {
                    cache.upsertReadings(device.deviceId, rows)
                } else {
                    cached
                }
                cache.setMeta(
                    device.deviceId,
                    DeviceCacheMeta(
                        newestHourStart = merged.lastOrNull()?.tsEpochSec ?: nowSec,
                        hasFullHistory = true
                    )
                )
                recomputeAndPublishReadings(merged, device.name)
            }.onFailure {
                _uiState.update { it.copy(chartLoading = false) }
            }

            _uiState.update { it.copy(backfillPercent = null, chartLoading = false) }
            startCurrentHourLiveObserver(uid, device)
        }
    }

    private suspend fun syncIncremental(uid: String, device: Device) {
        val nowSec = System.currentTimeMillis() / 1000L
        val sinceSec = allCachedReadings.lastOrNull()?.tsEpochSec ?: (nowSec - 24L * 3600L)

        runCatching {
            val rows = repository.fetchReadingsSince(
                uid = uid,
                deviceId = device.deviceId,
                sinceEpochSec = sinceSec
            )
            if (rows.isNotEmpty()) {
                val merged = cache.upsertReadings(device.deviceId, rows)
                cache.setMeta(
                    device.deviceId,
                    DeviceCacheMeta(
                        newestHourStart = merged.lastOrNull()?.tsEpochSec ?: nowSec,
                        hasFullHistory = true
                    )
                )
                recomputeAndPublishReadings(merged, device.name)
            }
        }
    }

    private fun startCurrentHourLiveObserver(uid: String, device: Device) {
        liveObserverJob?.cancel()
        if (!isForeground || uid.isBlank()) return
        liveObserverJob = viewModelScope.launch {
            val initialSince = allCachedReadings.lastOrNull()?.tsEpochSec
                ?: (System.currentTimeMillis() / 1000L - 3600L)
            repository.observeLiveReadings(uid, device.deviceId, initialSince)
                .catch { error ->
                    if (error is CancellationException) throw error
                    Log.w("EVWatch", "Telemetry polling stopped", error)
                }
                .collect { rows ->
                    if (rows.isNotEmpty()) {
                        val merged = cache.upsertReadings(device.deviceId, rows)
                        recomputeAndPublishReadings(merged, device.name)
                    }
                }
        }
    }

    fun selectTimeRange(range: TimeRange) {
        if (_uiState.value.selectedRange == range) return
        _uiState.update { it.copy(selectedRange = range) }
        val uid = _uiState.value.currentUid
        val device = _uiState.value.activeDevice
        viewModelScope.launch {
            val localComputed = withContext(Dispatchers.Default) {
                SupabaseRestClient.computeChartSeries(allCachedReadings, range)
            }
            _uiState.update { it.copy(chartReadings = localComputed) }
            if (uid != null && device != null) {
                runCatching {
                    repository.fetchChartSeries(uid, device.deviceId, range)
                }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { serverPoints ->
                    _uiState.update { it.copy(chartReadings = serverPoints) }
                }
            }
        }
    }

    fun selectChartMetric(metric: ChartMetric) {
        _uiState.update { it.copy(selectedMetric = metric) }
    }

    suspend fun monitorCharging(uid: String, deviceId: String) {
        while (currentCoroutineContext().isActive) {
            val revision = chargingRevision
            val status = try {
                repository.fetchChargingStatus(deviceId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            val receivedAt = SystemClock.elapsedRealtime()
            if (revision == chargingRevision) {
                _uiState.update { state ->
                    if (state.currentUid != uid || state.activeDevice?.deviceId != deviceId ||
                        (state.authScreen != AppScreen.DASHBOARD &&
                            !(state.authScreen == AppScreen.SETTINGS && state.preferences.debugMode)) ||
                        state.charging?.sending == true
                    ) {
                        state
                    } else {
                        val current = state.charging?.takeIf { it.deviceId == deviceId }
                            ?: ChargingUiState(deviceId)
                        state.copy(
                            charging = current.copy(
                                status = status,
                                sensorSnapshot = if (status == null) current.sensorSnapshot else status.sensorSnapshot,
                                connection = status?.toDeviceConnection(receivedAt) ?: current.connection
                            )
                        )
                    }
                }
            }
            delay(5_000L)
        }
    }

    fun requestCharging(enabled: Boolean) {
        val state = _uiState.value
        val uid = state.currentUid ?: return
        val deviceId = state.activeDevice?.deviceId ?: return
        val control = state.charging?.takeIf { it.deviceId == deviceId } ?: ChargingUiState(deviceId)
        if (control.sending || (enabled && control.status?.ready != true)) return

        chargingRevision++
        _uiState.update { it.copy(charging = control.copy(sending = true, commandFailed = false)) }
        viewModelScope.launch {
            val status = try {
                repository.requestCharging(deviceId, enabled, control.status?.session)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            chargingRevision++
            _uiState.update {
                if (it.currentUid != uid || it.activeDevice?.deviceId != deviceId) {
                    if (it.charging?.deviceId == deviceId) it.copy(charging = null) else it
                } else {
                    val current = it.charging ?: control
                    it.copy(
                        charging = current.copy(
                            status = status,
                            sensorSnapshot = if (status == null) current.sensorSnapshot else status.sensorSnapshot,
                            connection = status?.toDeviceConnection(SystemClock.elapsedRealtime())
                                ?: current.connection,
                            sending = false,
                            commandFailed = status == null
                        )
                    )
                }
            }
        }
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
        _uiState.update {
            it.copy(authScreen = AppScreen.SETTINGS, cacheClearedNotice = false, settingsMessage = null)
        }
        refreshAccount()
    }

    fun setPreferences(preferences: AppPreferences) {
        _uiState.update { it.copy(preferences = preferences) }
        viewModelScope.launch { prefs.setPreferences(preferences) }
    }

    fun refreshAccount() {
        if (_uiState.value.authScreen != AppScreen.SETTINGS) return
        val user = Firebase.auth.currentUser ?: return
        publishAccount(user)
        viewModelScope.launch {
            try {
                user.reload().awaitResult()
                publishAccount(user)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Keep showing the account details Firebase already has locally.
            }
        }
    }

    private fun publishAccount(user: FirebaseUser) {
        _uiState.update {
            if (it.currentUid != user.uid) it else it.copy(
                accountDisplayName = user.displayName.orEmpty(),
                accountEmail = user.email.orEmpty(),
                userEmail = user.email ?: user.phoneNumber.orEmpty()
            )
        }
    }

    fun saveAccountName(name: String) = updateAccount { user, strings ->
        user.updateProfile(UserProfileChangeRequest.Builder().setDisplayName(name.trim()).build()).awaitResult()
        strings.accountSaved
    }

    fun changeAccountEmail(email: String) = updateAccount { user, strings ->
        user.verifyBeforeUpdateEmail(email.trim()).awaitResult()
        strings.accountEmailSent
    }

    fun changeAccountPassword(password: String) = updateAccount { user, strings ->
        val email = user.email
        check(!email.isNullOrBlank()) { strings.accountPasswordNeedsEmail }
        if (user.providerData.any { it.providerId == EmailAuthProvider.PROVIDER_ID }) {
            user.updatePassword(password).awaitResult()
        } else {
            check(user.isEmailVerified) { strings.accountPasswordNeedsEmail }
            user.linkWithCredential(EmailAuthProvider.getCredential(email, password)).awaitResult()
        }
        strings.accountSaved
    }

    private fun updateAccount(update: suspend (FirebaseUser, AppStrings) -> String) {
        val user = Firebase.auth.currentUser ?: return
        runSettingsAction(user.uid) { strings ->
            val message = update(user, strings)
            publishAccount(user)
            message
        }
    }

    fun renameDevice(device: Device, name: String) {
        val uid = _uiState.value.currentUid ?: return
        val cleanedName = name.trim()
        if (cleanedName.length !in 1..64) return
        runSettingsAction(uid) { strings ->
            val savedName = repository.renameDevice(device.deviceId, cleanedName)
            _uiState.update { state ->
                if (state.currentUid != uid) state else state.copy(
                    devices = state.devices.map {
                        if (it.deviceId == device.deviceId) it.copy(name = savedName) else it
                    },
                    activeDevice = state.activeDevice?.let {
                        if (it.deviceId == device.deviceId) it.copy(name = savedName) else it
                    }
                )
            }
            strings.deviceRenamed
        }
    }

    private fun runSettingsAction(uid: String, action: suspend (AppStrings) -> String) {
        if (_uiState.value.settingsBusy) return
        _uiState.update { it.copy(settingsBusy = true, settingsMessage = null) }
        viewModelScope.launch {
            val strings = stringsFor(_uiState.value.language)
            val message = try {
                action(strings)
            } catch (e: CancellationException) {
                throw e
            } catch (_: FirebaseAuthRecentLoginRequiredException) {
                strings.accountRecentLogin
            } catch (e: Exception) {
                Log.w("EVWatch", "Settings update failed", e)
                e.localizedMessage ?: strings.settingsUpdateFailed
            }
            _uiState.update {
                if (it.currentUid != uid) it else it.copy(
                    settingsBusy = false, settingsMessage = message
                )
            }
        }
    }

    fun openConnectDevice(device: Device? = null) {
        provisioningJob?.cancel()
        bleProvisioner.disconnect()
        _uiState.update {
            it.copy(
                authScreen = AppScreen.CONNECT_DEVICE,
                bleSupported = bleProvisioner.isBleSupported(),
                bleStep = BleProvisionState.IDLE,
                scannedDevices = emptyList(),
                selectedBleDevice = null,
                wifiChangeDevice = device,
                wifiNetworks = emptyList(),
                selectedSsid = "",
                bleError = null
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
            AppScreen.CONNECT_DEVICE -> navigateBackInPairing()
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
        provisioningJob?.cancel()
        bleProvisioner.disconnect()
        _uiState.update {
            it.copy(
                bleSupported = bleProvisioner.isBleSupported(),
                bleStep = BleProvisionState.SCANNING,
                scannedDevices = emptyList(),
                selectedBleDevice = null,
                wifiNetworks = emptyList(),
                selectedSsid = "",
                bleError = null
            )
        }
        provisioningJob = viewModelScope.launch {
            try {
                val target = _uiState.value.wifiChangeDevice
                val found = bleProvisioner.scan().filter { device ->
                    target == null || device.name.isBlank() || device.name == target.deviceId
                }
                _uiState.update {
                    if (found.isEmpty()) {
                        it.copy(
                            bleStep = BleProvisionState.ERROR,
                            bleError = com.example.i18n.stringsFor(it.language).noDevicesFound
                        )
                    } else {
                        it.copy(bleStep = BleProvisionState.DEVICE_FOUND, scannedDevices = found)
                    }
                }
            } catch (e: Exception) {
                coroutineContext.ensureActive()
                _uiState.update {
                    val strings = stringsFor(it.language)
                    val message = when (e) {
                        is BluetoothDisabledException -> strings.bluetoothOff
                        is SecurityException -> strings.blePermissionRequired
                        is BleScanFailedException -> strings.bleScanError(e.code)
                        else -> strings.bleScanError(null)
                    }
                    it.copy(bleStep = BleProvisionState.ERROR, bleError = message)
                }
            }
        }
    }

    fun selectBleDevice(device: BleScannedDevice) {
        _uiState.update { it.copy(selectedBleDevice = device, wifiNetworks = emptyList()) }
        rescanWifi()
    }

    fun rescanWifi() {
        val device = _uiState.value.selectedBleDevice ?: return
        provisioningJob?.cancel()
        _uiState.update {
            it.copy(bleStep = BleProvisionState.LOADING_WIFI, selectedSsid = "", bleError = null)
        }
        provisioningJob = viewModelScope.launch {
            try {
                bleProvisioner.connect(device.id)
                val resolvedDevice = if (device.name.isBlank()) {
                    device.copy(name = bleProvisioner.readDeviceName().orEmpty())
                } else {
                    device
                }
                val state = _uiState.value
                val target = state.wifiChangeDevice
                if (target != null && resolvedDevice.name.ifBlank { resolvedDevice.id } != target.deviceId) {
                    bleProvisioner.disconnect()
                    showWifiError(stringsFor(state.language).bleWrongDevice)
                    return@launch
                }
                val networks = bleProvisioner.readWifiList()
                _uiState.update {
                    it.copy(
                        selectedBleDevice = resolvedDevice,
                        wifiNetworks = networks,
                        bleStep = BleProvisionState.CHOOSE_NETWORK
                    )
                }
            } catch (e: Exception) {
                coroutineContext.ensureActive()
                showWifiError(e.message ?: "Could not read Wi-Fi networks")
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
        provisioningJob?.cancel()
        _uiState.update {
            it.copy(bleStep = BleProvisionState.CHOOSE_NETWORK, selectedSsid = "", bleError = null)
        }
    }

    private fun navigateBackInPairing() {
        val state = _uiState.value
        when (state.bleStep) {
            BleProvisionState.ENTERING_PASSWORD,
            BleProvisionState.CONNECTING -> backToWifiList()
            BleProvisionState.CHOOSE_NETWORK,
            BleProvisionState.LOADING_WIFI -> {
                provisioningJob?.cancel()
                bleProvisioner.disconnect()
                _uiState.update {
                    it.copy(
                        bleStep = BleProvisionState.DEVICE_FOUND,
                        selectedBleDevice = null,
                        wifiNetworks = emptyList(),
                        selectedSsid = "",
                        bleError = null
                    )
                }
            }
            BleProvisionState.IDLE -> {
                if (state.activeDevice != null) {
                    _uiState.update { it.copy(authScreen = AppScreen.DASHBOARD) }
                } else {
                    openSettings()
                }
            }
            else -> retryBle()
        }
    }

    fun sendWifiCredentials(ssid: String, password: String, deviceName: String) {
        val uid = _uiState.value.currentUid ?: return
        val bleDevice = _uiState.value.selectedBleDevice ?: return
        val cleanSsid = ssid.trim()
        if (cleanSsid.isEmpty()) return

        val rawDeviceId = bleDevice.name.ifBlank { bleDevice.id }.trim()
        val target = _uiState.value.wifiChangeDevice
        if (target != null && rawDeviceId != target.deviceId) return
        provisioningJob?.cancel()
        _uiState.update { it.copy(bleStep = BleProvisionState.CONNECTING, bleError = null) }

        provisioningJob = viewModelScope.launch {
            try {
                bleProvisioner.requireProvisioningService()
                val existingDevice = _uiState.value.wifiChangeDevice
                val claimed = repository.claimDevice(
                    deviceId = rawDeviceId,
                    name = existingDevice?.name ?: deviceName
                )
                val result = withTimeoutOrNull(60_000L) {
                    bleProvisioner.sendCredentials(cleanSsid, password, claimed.deviceKey)
                        .first { it != BleConnectionAck.CONNECTING }
                }
                when (result) {
                    BleConnectionAck.CONNECTED -> finishPairing(
                        uid = uid,
                        claimedDevice = Device(
                            id = existingDevice?.id ?: claimed.deviceId,
                            userId = uid,
                            deviceId = claimed.deviceId,
                            name = claimed.name,
                            createdAt = existingDevice?.createdAt.orEmpty()
                        )
                    )
                    BleConnectionAck.FAILED -> showWifiError("ESP32 could not join Wi-Fi \"$cleanSsid\".")
                    else -> showWifiError("Timed out waiting for the ESP32 to connect to Wi-Fi.")
                }
            } catch (e: Exception) {
                coroutineContext.ensureActive()
                showWifiError(e.message ?: "Provisioning error")
            }
        }
    }

    private suspend fun finishPairing(uid: String, claimedDevice: Device) {
        prefs.setActiveDeviceId(claimedDevice.deviceId)
        bleProvisioner.disconnect()
        allCachedReadings = emptyList()
        _uiState.update {
            it.copy(
                devices = it.devices.filterNot { device -> device.deviceId == claimedDevice.deviceId } + claimedDevice,
                activeDevice = claimedDevice,
                bleStep = BleProvisionState.SUCCESS,
                wifiChangeDevice = null,
                latestReading = null,
                secondsSinceLastUpdate = null,
                chartReadings = emptyList(),
                authScreen = AppScreen.DASHBOARD
            )
        }
        startTelemetryForDevice(uid, claimedDevice)
    }

    private fun showWifiError(message: String) {
        _uiState.update {
            it.copy(bleStep = BleProvisionState.CHOOSE_NETWORK, selectedSsid = "", bleError = message)
        }
    }

    fun retryBle() {
        provisioningJob?.cancel()
        bleProvisioner.disconnect()
        _uiState.update {
            it.copy(
                bleStep = BleProvisionState.IDLE,
                selectedBleDevice = null,
                wifiNetworks = emptyList(),
                selectedSsid = "",
                bleError = null
            )
        }
    }

    suspend fun cleanupBeforeSignOut() {
        withContext(NonCancellable) {
            syncJob?.cancel()
            liveObserverJob?.cancel()
            provisioningJob?.cancel()
            bleProvisioner.disconnect()
            allCachedReadings = emptyList()
            prefs.setActiveDeviceId(null)
            _uiState.update {
                BatterySafeUiState(
                    isInitializing = false,
                    language = it.language,
                    preferences = it.preferences,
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
