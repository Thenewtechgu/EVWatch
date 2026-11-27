package com.example.ui.screens

import android.content.Intent
import android.provider.Settings
import androidx.core.net.toUri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Bluetooth
import androidx.compose.material.icons.rounded.BluetoothSearching
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.example.ble.bleRuntimePermissions
import com.example.ble.hasBlePermissions
import com.example.i18n.AppStrings
import com.example.model.BleProvisionState
import com.example.model.BleScannedDevice
import com.example.model.WifiNetwork
import com.example.ui.theme.JetBrainsMono
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusRed
import com.example.ui.theme.StatusYellow

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectDeviceScreen(
    strings: AppStrings,
    bleSupported: Boolean,
    bleStep: BleProvisionState,
    scannedDevices: List<BleScannedDevice>,
    wifiNetworks: List<WifiNetwork>,
    selectedSsid: String,
    wifiChangeDevice: com.example.model.Device?,
    bleError: String?,
    onStartScan: () -> Unit,
    onSelectBleDevice: (BleScannedDevice) -> Unit,
    onChooseSsid: (String) -> Unit,
    onRescanWifi: () -> Unit,
    onBackToWifiList: () -> Unit,
    onSendCredentials: (ssid: String, password: String, deviceName: String) -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit
) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val requiredPermissions = remember { bleRuntimePermissions() }
    var hasBlePermission by remember { mutableStateOf(context.hasBlePermissions()) }
    var requestedPermissions by rememberSaveable { mutableStateOf(false) }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        hasBlePermission = context.hasBlePermissions()
    }
    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions()
    ) {
        hasBlePermission = context.hasBlePermissions()
        if (hasBlePermission) onStartScan()
    }

    fun startScanWithPermissions() {
        hasBlePermission = context.hasBlePermissions()
        when {
            hasBlePermission -> onStartScan()
            requestedPermissions && activity != null && requiredPermissions.none {
                ActivityCompat.shouldShowRequestPermissionRationale(activity, it)
            } -> context.startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri())
            )
            else -> {
                requestedPermissions = true
                permissionLauncher.launch(requiredPermissions)
            }
        }
    }

    var useHiddenSsid by rememberSaveable { mutableStateOf(false) }
    var customSsid by rememberSaveable { mutableStateOf("") }
    var wifiPassword by rememberSaveable(selectedSsid) { mutableStateOf("") }
    var deviceName by rememberSaveable(strings.deviceNameDefault) {
        mutableStateOf(strings.deviceNameDefault)
    }

    BackHandler {
        onBack()
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text(if (wifiChangeDevice == null) strings.connectTitle else strings.changeWifi, fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("connect_back_button")) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = strings.backBtn)
                    }
                },
                actions = {
                    IconButton(onClick = onOpenSettings, modifier = Modifier.testTag("connect_settings_button")) {
                        Icon(Icons.Rounded.Settings, contentDescription = strings.settingsTitle)
                    }
                }
            )
        }
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 560.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                Text(
                    text = wifiChangeDevice?.let { strings.changeWifiHint(it.name) } ?: strings.connectSubtitle,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                if (!bleSupported) {
                    Card(
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, StatusYellow.copy(alpha = 0.5f)),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                    ) {
                        Row(modifier = Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.ErrorOutline, contentDescription = null, tint = StatusYellow)
                            Spacer(Modifier.width(12.dp))
                            Text(strings.bleNotSupported, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }

                when (bleStep) {
                    BleProvisionState.IDLE -> {
                        Card(
                            shape = RoundedCornerShape(20.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(14.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.BluetoothSearching,
                                    contentDescription = null,
                                    modifier = Modifier.size(48.dp),
                                    tint = MaterialTheme.colorScheme.primary
                                )
                                if (!hasBlePermission) {
                                    Text(
                                        text = strings.blePermissionRequired,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                    Button(
                                        onClick = ::startScanWithPermissions,
                                        shape = RoundedCornerShape(14.dp),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(48.dp)
                                            .testTag("grant_ble_permission_button")
                                    ) {
                                        Text(strings.grantBlePermissionBtn)
                                    }
                                } else {
                                    Button(
                                        onClick = ::startScanWithPermissions,
                                        enabled = bleSupported,
                                        shape = RoundedCornerShape(14.dp),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(48.dp)
                                            .testTag("start_ble_scan_button")
                                    ) {
                                        Icon(Icons.Rounded.Bluetooth, contentDescription = null)
                                        Spacer(Modifier.width(8.dp))
                                        Text(strings.startScanBtn)
                                    }
                                }
                            }
                        }
                    }

                    BleProvisionState.SCANNING,
                    BleProvisionState.LOADING_WIFI,
                    BleProvisionState.CONNECTING -> {
                        val stepText = when (bleStep) {
                            BleProvisionState.SCANNING -> strings.stepScanning
                            BleProvisionState.LOADING_WIFI -> strings.stepLoadingWifi
                            else -> strings.stepConnecting
                        }
                        Card(
                            shape = RoundedCornerShape(20.dp),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(28.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(16.dp)
                            ) {
                                CircularProgressIndicator()
                                Text(
                                    text = stepText,
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                            }
                        }
                    }

                    BleProvisionState.DEVICE_FOUND -> {
                        Text(
                            text = strings.stepDeviceFound,
                            style = MaterialTheme.typography.titleMedium,
                            color = StatusGreen
                        )
                        Text(
                            text = strings.chooseDeviceToConnect,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        scannedDevices.forEach { dev ->
                            Card(
                                shape = RoundedCornerShape(16.dp),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectBleDevice(dev) }
                                    .testTag("ble_device_${dev.id}")
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column {
                                        Text(dev.name.ifBlank { strings.appName }, style = MaterialTheme.typography.titleMedium)
                                        Text(
                                            text = dev.id,
                                            fontFamily = JetBrainsMono,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                    Text(
                                        text = strings.signalStrength(dev.rssi),
                                        fontFamily = JetBrainsMono,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                        OutlinedButton(
                            onClick = ::startScanWithPermissions,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("rescan_ble_button")
                        ) {
                            Icon(Icons.Rounded.Refresh, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text(strings.rescanBtn)
                        }
                    }

                    BleProvisionState.CHOOSE_NETWORK -> {
                        Text(
                            text = strings.stepChooseNetwork,
                            style = MaterialTheme.typography.titleMedium
                        )
                        if (!bleError.isNullOrBlank()) {
                            Text(bleError, color = MaterialTheme.colorScheme.error)
                        }
                        OutlinedButton(
                            onClick = onRescanWifi,
                            modifier = Modifier.fillMaxWidth().testTag("rescan_wifi_button")
                        ) {
                            Text(strings.rescanBtn)
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(strings.hiddenSsidToggle, style = MaterialTheme.typography.bodyLarge)
                            Switch(
                                checked = useHiddenSsid,
                                onCheckedChange = { useHiddenSsid = it },
                                modifier = Modifier.testTag("hidden_ssid_switch")
                            )
                        }
                        if (useHiddenSsid) {
                            OutlinedTextField(
                                value = customSsid,
                                onValueChange = { customSsid = it },
                                label = { Text(strings.ssidPlaceholder) },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("hidden_ssid_input")
                            )
                            Button(
                                onClick = { if (customSsid.isNotBlank()) onChooseSsid(customSsid) },
                                enabled = customSsid.isNotBlank(),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("use_hidden_ssid_button")
                            ) {
                                Text(strings.stepEnteringPassword)
                            }
                        } else {
                            wifiNetworks.forEach { net ->
                                Card(
                                    shape = RoundedCornerShape(14.dp),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { onChooseSsid(net.ssid) }
                                        .testTag("wifi_item_${net.ssid}")
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(14.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Icon(Icons.Rounded.Wifi, contentDescription = null)
                                            Spacer(Modifier.width(10.dp))
                                            Text(net.ssid, style = MaterialTheme.typography.titleMedium)
                                        }
                                        Text(
                                            text = "${net.rssi} dBm",
                                            fontFamily = JetBrainsMono,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                            }
                        }
                    }

                    BleProvisionState.ENTERING_PASSWORD -> {
                        Text(
                            text = "${strings.stepEnteringPassword}: $selectedSsid",
                            style = MaterialTheme.typography.titleMedium
                        )
                        if (wifiChangeDevice == null) {
                            OutlinedTextField(
                                value = deviceName,
                                onValueChange = { deviceName = it },
                                label = { Text(strings.deviceNameLabel) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("device_name_input")
                            )
                        }
                        OutlinedTextField(
                            value = wifiPassword,
                            onValueChange = { wifiPassword = it },
                            label = { Text(strings.wifiPasswordPlaceholder) },
                            leadingIcon = { Icon(Icons.Rounded.Lock, contentDescription = null) },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("wifi_password_input")
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            OutlinedButton(
                                onClick = onBackToWifiList,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                            ) {
                                Text(strings.backBtn)
                            }
                            Button(
                                onClick = {
                                    onSendCredentials(
                                        selectedSsid,
                                        wifiPassword,
                                        deviceName.ifBlank { strings.deviceNameDefault }
                                    )
                                },
                                modifier = Modifier
                                    .weight(1.4f)
                                    .height(48.dp)
                                    .testTag("send_wifi_credentials_button")
                            ) {
                                Text(strings.sendCredentialsBtn)
                            }
                        }
                    }

                    BleProvisionState.SUCCESS -> {
                        Card(
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(1.dp, StatusGreen),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.CheckCircle,
                                    contentDescription = null,
                                    tint = StatusGreen,
                                    modifier = Modifier.size(48.dp)
                                )
                                Spacer(Modifier.height(10.dp))
                                Text(strings.stepSuccess, style = MaterialTheme.typography.titleLarge)
                            }
                        }
                    }

                    BleProvisionState.ERROR -> {
                        Card(
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(1.dp, StatusRed),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(20.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.ErrorOutline, contentDescription = null, tint = StatusRed)
                                    Spacer(Modifier.width(10.dp))
                                    Text(
                                        text = strings.stepError,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = StatusRed
                                    )
                                }
                                if (!bleError.isNullOrBlank()) {
                                    Text(
                                        text = bleError,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                Button(
                                    onClick = onRetry,
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp)
                                        .testTag("ble_retry_button")
                                ) {
                                    Text(strings.retryBtn)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
