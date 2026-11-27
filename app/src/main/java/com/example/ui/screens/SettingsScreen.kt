package com.example.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.example.config.ThresholdsConfig
import com.example.data.AppPreferences
import com.example.i18n.AppLanguage
import com.example.i18n.AppStrings
import com.example.model.Device
import com.example.model.SensorSnapshot
import com.example.ui.theme.JetBrainsMono
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusRed
import com.example.ui.theme.StatusYellow

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    language: AppLanguage,
    strings: AppStrings,
    userEmail: String,
    accountDisplayName: String,
    accountEmail: String,
    preferences: AppPreferences,
    darkTheme: Boolean,
    sensorSnapshot: SensorSnapshot?,
    currentEpochSec: Long,
    settingsBusy: Boolean,
    settingsMessage: String?,
    onPreferencesChange: (AppPreferences) -> Unit,
    onSaveName: (String) -> Unit,
    onChangeEmail: (String) -> Unit,
    onChangePassword: (String) -> Unit,
    onRenameDevice: (Device, String) -> Unit,
    devices: List<Device>,
    activeDevice: Device?,
    cacheClearedNotice: Boolean,
    onLanguageChange: (AppLanguage) -> Unit,
    onSelectDevice: (Device) -> Unit,
    onRemoveDevice: (String) -> Unit,
    onAddOrChangeDevice: () -> Unit,
    onChangeWifi: (Device) -> Unit,
    onClearCache: () -> Unit,
    onSignOut: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler { onBack() }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(settingsMessage) {
        if (settingsMessage != null) snackbar.showSnackbar(settingsMessage)
    }

    var renameTarget by remember { mutableStateOf<Device?>(null) }
    renameTarget?.let { device ->
        var newName by remember(device) { mutableStateOf(device.name) }
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text(strings.renameDevice) },
            text = {
                OutlinedTextField(
                    value = newName,
                    onValueChange = { newName = it.take(64) },
                    label = { Text(strings.deviceNameLabel) },
                    singleLine = true
                )
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text(strings.cancelAction) }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        onRenameDevice(device, newName)
                        renameTarget = null
                    },
                    enabled = !settingsBusy && newName.isNotBlank() && newName.trim() != device.name
                ) { Text(strings.saveAction) }
            }
        )
    }

    val displayAccount = if (userEmail.endsWith("@users.batterysafe.app")) {
        userEmail.removeSuffix("@users.batterysafe.app")
    } else {
        userEmail
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbar) },
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text(strings.settingsTitle, fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("settings_back_button")) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = strings.backBtn)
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
                AccountSettings(
                    strings, displayAccount, accountDisplayName, accountEmail, settingsBusy,
                    onSaveName, onChangeEmail, onChangePassword
                )

                // Language Toggle
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Language, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text(strings.languageLabel, style = MaterialTheme.typography.titleMedium)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            AppLanguage.entries.forEach { lang ->
                                FilterChip(
                                    selected = language == lang,
                                    onClick = { onLanguageChange(lang) },
                                    label = { Text(lang.label) },
                                    modifier = Modifier.testTag("settings_lang_${lang.code}")
                                )
                            }
                        }
                    }
                }

                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SettingsSwitch(strings.darkMode, darkTheme) {
                            onPreferencesChange(preferences.copy(darkMode = it))
                        }
                        SettingsSwitch(strings.debugMode, preferences.debugMode) {
                            onPreferencesChange(preferences.copy(debugMode = it))
                        }
                        Text(strings.debugModeHint, style = MaterialTheme.typography.bodySmall)
                    }
                }
                if (preferences.debugMode) {
                    if (activeDevice == null) Text(strings.debugNoDevice)
                    else SensorSnapshotCard(sensorSnapshot, currentEpochSec, strings)
                }

                // Emergency Alerts (Status 2 & 3)
                val context = LocalContext.current
                var notifGranted by remember {
                    mutableStateOf(
                        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                            ContextCompat.checkSelfPermission(
                                context,
                                Manifest.permission.POST_NOTIFICATIONS
                            ) == PackageManager.PERMISSION_GRANTED
                    )
                }
                val notifLauncher = rememberLauncherForActivityResult(
                    contract = ActivityResultContracts.RequestPermission()
                ) { granted ->
                    notifGranted = granted
                }

                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Rounded.NotificationsActive,
                                contentDescription = null,
                                tint = if (notifGranted) StatusGreen else MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(strings.alertsSectionTitle, style = MaterialTheme.typography.titleMedium)
                        }
                        Text(
                            text = strings.alertsSectionDesc,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        SettingsSwitch(strings.alertsToggle, preferences.alertsEnabled) {
                            onPreferencesChange(preferences.copy(alertsEnabled = it))
                        }
                        if (!preferences.alertsEnabled) {
                            Text(strings.alertsDisabled, style = MaterialTheme.typography.bodySmall)
                        } else if (notifGranted) {
                            Text(
                                text = strings.alertsEnabledLabel,
                                style = MaterialTheme.typography.labelMedium,
                                color = StatusGreen
                            )
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            OutlinedButton(
                                onClick = { notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) },
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("enable_alerts_button")
                            ) {
                                Text(strings.alertsEnableBtn)
                            }
                        }
                    }
                }

                // Paired Devices
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Memory, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text(strings.devicesSection, style = MaterialTheme.typography.titleMedium)
                        }

                        devices.forEach { dev ->
                            val isActive = dev.deviceId == activeDevice?.deviceId
                            Card(
                                shape = RoundedCornerShape(14.dp),
                                colors = CardDefaults.cardColors(
                                    containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)
                                ),
                                border = BorderStroke(
                                    width = if (isActive) 1.5.dp else 1.dp,
                                    color = if (isActive) StatusGreen else MaterialTheme.colorScheme.outlineVariant
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectDevice(dev) }
                                    .testTag("device_row_${dev.deviceId}")
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(dev.name, style = MaterialTheme.typography.titleMedium)
                                        Text(
                                            text = dev.deviceId,
                                            fontFamily = JetBrainsMono,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        if (isActive) {
                                            Icon(
                                                imageVector = Icons.Rounded.CheckCircle,
                                                contentDescription = strings.activeDeviceLabel,
                                                tint = StatusGreen
                                            )
                                        }
                                        IconButton(
                                            onClick = { renameTarget = dev },
                                            enabled = !settingsBusy,
                                            modifier = Modifier.testTag("rename_device_${dev.deviceId}")
                                        ) {
                                            Icon(Icons.Rounded.Edit, contentDescription = strings.renameDevice)
                                        }
                                        IconButton(
                                            onClick = { onChangeWifi(dev) },
                                            modifier = Modifier.testTag("change_wifi_${dev.deviceId}")
                                        ) {
                                            Icon(Icons.Rounded.Wifi, contentDescription = strings.changeWifi)
                                        }
                                        IconButton(
                                            onClick = { onRemoveDevice(dev.deviceId) },
                                            modifier = Modifier.testTag("remove_device_${dev.deviceId}")
                                        ) {
                                            Icon(
                                                imageVector = Icons.Rounded.DeleteOutline,
                                                contentDescription = strings.removeDeviceBtn,
                                                tint = StatusRed
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        OutlinedButton(
                            onClick = onAddOrChangeDevice,
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("add_change_device_button")
                        ) {
                            Icon(Icons.Rounded.AddCircleOutline, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text(strings.addOrChangeDeviceBtn)
                        }
                    }
                }

                // On-device Cache
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Storage, contentDescription = null)
                                Spacer(Modifier.width(8.dp))
                                Text(strings.cacheSection, style = MaterialTheme.typography.titleMedium)
                            }
                            OutlinedButton(
                                onClick = onClearCache,
                                modifier = Modifier.testTag("clear_cache_button")
                            ) {
                                Text(strings.clearCacheBtn)
                            }
                        }
                        if (cacheClearedNotice) {
                            Text(
                                text = strings.cacheClearedMsg,
                                style = MaterialTheme.typography.labelMedium,
                                color = StatusGreen
                            )
                        }
                    }
                }

                // Thresholds Reference
                Card(
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(strings.thresholdsSection, style = MaterialTheme.typography.titleMedium)
                        ThresholdRow("MQ135", ThresholdsConfig.MQ135_YELLOW, ThresholdsConfig.MQ135_RED, "")
                        ThresholdRow("TVOC", ThresholdsConfig.TVOC_YELLOW, ThresholdsConfig.TVOC_RED, "ppb")
                        ThresholdRow(strings.metricTemp, ThresholdsConfig.TEMP_YELLOW, ThresholdsConfig.TEMP_RED, "°C")
                    }
                }

                Button(
                    onClick = onSignOut,
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = StatusRed.copy(alpha = 0.14f),
                        contentColor = StatusRed
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("sign_out_button")
                ) {
                    Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text(strings.signOutBtn, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
private fun ThresholdRow(name: String, yellow: Double, red: Double, unit: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(name, style = MaterialTheme.typography.bodyMedium)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "> ${yellow.toInt()}$unit",
                fontFamily = JetBrainsMono,
                style = MaterialTheme.typography.labelSmall,
                color = StatusYellow
            )
            Text(
                text = "> ${red.toInt()}$unit",
                fontFamily = JetBrainsMono,
                style = MaterialTheme.typography.labelSmall,
                color = StatusRed
            )
        }
    }
}

@Composable
private fun SettingsSwitch(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().toggleable(checked, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Switch(checked = checked, onCheckedChange = null)
    }
}

@Composable
private fun AccountSettings(
    strings: AppStrings,
    displayAccount: String,
    displayName: String,
    currentEmail: String,
    busy: Boolean,
    onSaveName: (String) -> Unit,
    onChangeEmail: (String) -> Unit,
    onChangePassword: (String) -> Unit
) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (displayAccount.isNotBlank()) {
                Text(displayAccount, style = MaterialTheme.typography.bodyMedium)
            }
            OutlinedButton(onClick = { expanded = !expanded }) { Text(strings.accountSettings) }
            if (expanded) {
                var name by rememberSaveable(displayName) { mutableStateOf(displayName) }
                var email by rememberSaveable(currentEmail) { mutableStateOf(currentEmail) }
                var password by remember { mutableStateOf("") }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(64) },
                    label = { Text(strings.accountName) },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                TextButton(enabled = !busy && name.isNotBlank() && name.trim() != displayName,
                    onClick = { onSaveName(name) }) { Text(strings.accountSaveName) }
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    label = { Text(strings.accountNewEmail) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                TextButton(enabled = !busy && "@" in email && email.trim() != currentEmail,
                    onClick = { onChangeEmail(email) }) { Text(strings.accountChangeEmail) }
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text(strings.accountNewPassword) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                if (currentEmail.isBlank()) {
                    Text(strings.accountPasswordNeedsEmail, style = MaterialTheme.typography.bodySmall)
                }
                TextButton(enabled = !busy && currentEmail.isNotBlank() && password.length >= 6, onClick = {
                    onChangePassword(password)
                    password = ""
                }) { Text(strings.accountChangePassword) }
            }
        }
    }
}
