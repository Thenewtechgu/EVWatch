package com.example

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.view.WindowCompat
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.awaitResult
import com.example.i18n.stringsFor
import com.example.model.AppScreen
import com.example.ui.BatterySafeViewModel
import com.example.ui.screens.ConnectDeviceScreen
import com.example.ui.screens.DashboardScreen
import com.example.ui.screens.HomeScreen
import com.example.ui.screens.LoginScreen
import com.example.ui.screens.SettingsScreen
import com.example.ui.theme.BatterySafeTheme
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.Companion.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
import com.google.firebase.Firebase
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.analytics.analytics
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val viewModel: BatterySafeViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Firebase.analytics

        setContent {
            val state by viewModel.uiState.collectAsStateWithLifecycle()
            val strings = stringsFor(state.language)
            val lifecycleOwner = LocalLifecycleOwner.current
            val context = LocalContext.current
            val scope = rememberCoroutineScope()
            val credentialManager = remember(context) { CredentialManager.create(context) }

            var currentUser by remember { mutableStateOf<FirebaseUser?>(Firebase.auth.currentUser) }

            DisposableEffect(Unit) {
                val listener = FirebaseAuth.AuthStateListener { auth ->
                    currentUser = auth.currentUser
                }
                Firebase.auth.addAuthStateListener(listener)
                onDispose {
                    Firebase.auth.removeAuthStateListener(listener)
                }
            }

            DisposableEffect(lifecycleOwner) {
                val observer = LifecycleEventObserver { _, event ->
                    when (event) {
                        Lifecycle.Event.ON_START -> {
                            viewModel.setForegroundActive(true)
                            viewModel.resumePhoneVerification(this@MainActivity)
                            viewModel.refreshAccount()
                        }
                        Lifecycle.Event.ON_STOP -> viewModel.setForegroundActive(false)
                        else -> Unit
                    }
                }
                lifecycleOwner.lifecycle.addObserver(observer)
                onDispose {
                    lifecycleOwner.lifecycle.removeObserver(observer)
                }
            }

            // Sync ViewModel state when FirebaseAuth user changes
            LaunchedEffect(currentUser?.uid) {
                val user = currentUser
                if (user != null) {
                    viewModel.onUserAuthenticated(user.uid, user.email ?: user.phoneNumber.orEmpty())
                } else {
                    viewModel.markInitializedUnauthenticated()
                }
            }

            val shouldPollDevice = state.authScreen == AppScreen.DASHBOARD ||
                (state.authScreen == AppScreen.SETTINGS && state.preferences.debugMode)
            LaunchedEffect(currentUser?.uid, shouldPollDevice, state.isInitializing, state.activeDevice?.deviceId, lifecycleOwner) {
                val uid = currentUser?.uid
                val deviceId = state.activeDevice?.deviceId
                if (uid != null && !state.isInitializing && shouldPollDevice && deviceId != null) {
                    lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                        viewModel.monitorCharging(uid, deviceId)
                    }
                }
            }

            val darkTheme = state.preferences.darkMode ?: isSystemInDarkTheme()
            SideEffect {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !darkTheme
                    isAppearanceLightNavigationBars = !darkTheme
                }
            }

            BatterySafeTheme(darkTheme = darkTheme) {
                Surface(modifier = Modifier.fillMaxSize()) {
                    val user = currentUser
                    if (user == null) {
                        if (state.isInitializing) {
                            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator()
                            }
                        } else {
                            when (state.unauthScreen) {
                                AppScreen.LOGIN -> LoginScreen(
                                    language = state.language,
                                    strings = strings,
                                    isLoading = state.authLoading,
                                    errorMessage = state.authError,
                                    phoneCodeSentTo = state.phoneCodeSentTo,
                                    onSendPhoneCode = { viewModel.sendPhoneCode(this@MainActivity, it) },
                                    onVerifyPhoneCode = viewModel::verifyPhoneCode,
                                    onChangePhoneNumber = viewModel::cancelPhoneVerification,
                                    resetPasswordLoading = state.resetPasswordLoading,
                                    resetPasswordSent = state.resetPasswordSent,
                                    resetPasswordError = state.resetPasswordError,
                                    onLanguageChange = viewModel::setLanguage,
                                    onGoogleSignInClick = {
                                        viewModel.setAuthLoading(true, null)
                                        onGoogleSignInClicked(
                                            activity = this@MainActivity,
                                            networkError = strings.googleSignInNetworkError,
                                            credentialManager = credentialManager,
                                            scope = scope,
                                            onAuthSuccess = {
                                                viewModel.setAuthLoading(false, null)
                                                currentUser = Firebase.auth.currentUser
                                            },
                                            onAuthError = { msg ->
                                                viewModel.setAuthLoading(false, msg)
                                            },
                                            onAuthCancelled = {
                                                viewModel.setAuthLoading(false, null)
                                            }
                                        )
                                    },
                                    onEmailSignIn = viewModel::signInWithEmail,
                                    onSendResetEmail = viewModel::sendPasswordResetEmail,
                                    onClearResetFeedback = viewModel::clearResetPasswordFeedback,
                                    onBackToHome = viewModel::backToHomeFromLogin
                                )

                                else -> HomeScreen(
                                    language = state.language,
                                    strings = strings,
                                    onLanguageChange = viewModel::setLanguage,
                                    onGoToLogin = viewModel::openLoginFromHome
                                )
                            }
                        }
                    } else {
                        key(user.uid) {
                            if (state.isInitializing) {
                                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                    CircularProgressIndicator()
                                }
                            } else {
                                when (state.authScreen) {
                                    AppScreen.CONNECT_DEVICE -> ConnectDeviceScreen(
                                        strings = strings,
                                        bleSupported = state.bleSupported,
                                        bleStep = state.bleStep,
                                        scannedDevices = state.scannedDevices,
                                        wifiNetworks = state.wifiNetworks,
                                        selectedSsid = state.selectedSsid,
                                        wifiChangeDevice = state.wifiChangeDevice,
                                        bleError = state.bleError,
                                        onStartScan = viewModel::startBleScan,
                                        onSelectBleDevice = viewModel::selectBleDevice,
                                        onChooseSsid = viewModel::chooseSsid,
                                        onRescanWifi = viewModel::rescanWifi,
                                        onBackToWifiList = viewModel::backToWifiList,
                                        onSendCredentials = viewModel::sendWifiCredentials,
                                        onRetry = viewModel::retryBle,
                                        onBack = viewModel::navigateBack,
                                        onOpenSettings = viewModel::openSettings
                                    )

                                    AppScreen.SETTINGS -> SettingsScreen(
                                        language = state.language,
                                        strings = strings,
                                        userEmail = state.userEmail,
                                        accountDisplayName = state.accountDisplayName,
                                        accountEmail = state.accountEmail,
                                        preferences = state.preferences,
                                        darkTheme = darkTheme,
                                        sensorSnapshot = state.charging?.takeIf { it.deviceId == state.activeDevice?.deviceId }?.sensorSnapshot,
                                        currentEpochSec = state.currentEpochSec,
                                        settingsBusy = state.settingsBusy,
                                        settingsMessage = state.settingsMessage,
                                        onPreferencesChange = viewModel::setPreferences,
                                        onSaveName = viewModel::saveAccountName,
                                        onChangeEmail = viewModel::changeAccountEmail,
                                        onChangePassword = viewModel::changeAccountPassword,
                                        onRenameDevice = viewModel::renameDevice,
                                        devices = state.devices,
                                        activeDevice = state.activeDevice,
                                        cacheClearedNotice = state.cacheClearedNotice,
                                        onLanguageChange = viewModel::setLanguage,
                                        onSelectDevice = viewModel::selectActiveDevice,
                                        onRemoveDevice = viewModel::removeDevice,
                                        onAddOrChangeDevice = { viewModel.openConnectDevice() },
                                        onChangeWifi = viewModel::openConnectDevice,
                                        onClearCache = viewModel::clearLocalCache,
                                        onSignOut = {
                                            scope.launch {
                                                withContext(NonCancellable) {
                                                    viewModel.cleanupBeforeSignOut()
                                                    try {
                                                        credentialManager.clearCredentialState(
                                                            ClearCredentialStateRequest()
                                                        )
                                                    } catch (e: Exception) {
                                                        Log.w("Auth", "Failed to clear credential state: ${e.message}")
                                                    } finally {
                                                        Firebase.auth.signOut()
                                                    }
                                                }
                                            }
                                        },
                                        onBack = viewModel::navigateBack
                                    )

                                    else -> DashboardScreen(
                                        device = state.activeDevice,
                                        latestReading = state.latestReading,
                                        secondsSinceLastUpdate = state.secondsSinceLastUpdate,
                                        currentEpochSec = state.currentEpochSec,
                                        charging = state.charging?.takeIf { it.deviceId == state.activeDevice?.deviceId },
                                        onRequestCharging = viewModel::requestCharging,
                                        backfillPercent = state.backfillPercent,
                                        selectedRange = state.selectedRange,
                                        selectedMetric = state.selectedMetric,
                                        chartReadings = state.chartReadings,
                                        chartLoading = state.chartLoading,
                                        strings = strings,
                                        onSelectRange = viewModel::selectTimeRange,
                                        onSelectMetric = viewModel::selectChartMetric,
                                        onRefresh = viewModel::refreshDashboard,
                                        onChangeWifi = viewModel::openConnectDevice,
                                        onOpenSettings = viewModel::openSettings
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun onGoogleSignInClicked(
    activity: Activity,
    networkError: String,
    credentialManager: CredentialManager,
    scope: CoroutineScope,
    onAuthSuccess: () -> Unit,
    onAuthError: (String) -> Unit,
    onAuthCancelled: () -> Unit
) {
    if (!activity.hasNetworkCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
        onAuthError(networkError)
        return
    }

    val clientId = runCatching { activity.getString(R.string.default_web_client_id) }
        .getOrNull()
        ?.takeIf { it.isNotBlank() }
    if (clientId == null) {
        onAuthError("Missing default_web_client_id in Firebase configuration.")
        return
    }

    val signInOption = GetSignInWithGoogleOption.Builder(serverClientId = clientId).build()
    val request = GetCredentialRequest.Builder()
        .addCredentialOption(signInOption)
        .build()

    scope.launch {
        try {
            val cred = credentialManager.getCredential(activity, request).credential
            if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                val token = GoogleIdTokenCredential.createFrom(cred.data).idToken
                Firebase.auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null)).awaitResult()
                onAuthSuccess()
            } else {
                onAuthError("Unexpected credential type")
            }
        } catch (e: GetCredentialCancellationException) {
            if (activity.hasNetworkCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                onAuthCancelled()
            } else {
                onAuthError(networkError)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: FirebaseNetworkException) {
            Log.w("Auth", "Network error while signing in with Google", e)
            onAuthError(networkError)
        } catch (e: Exception) {
            Log.e("Auth", "Google Sign-In failed", e)
            onAuthError(e.localizedMessage ?: "Sign in failed")
        }
    }
}

private fun Context.hasNetworkCapability(capability: Int): Boolean {
    val manager = getSystemService(ConnectivityManager::class.java) ?: return false
    return manager.getNetworkCapabilities(manager.activeNetwork)?.hasCapability(capability) == true
}
