package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Thermostat
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.config.ThresholdsConfig
import com.example.i18n.AppStrings
import com.example.model.ChartMetric
import com.example.model.Device
import com.example.model.Reading
import com.example.model.SensorSnapshot
import com.example.model.SafetyLevel
import com.example.model.TimeRange
import com.example.ui.components.CircularTelemetryGauge
import com.example.ui.components.Mq135Icon
import com.example.ui.components.TvocIcon
import com.example.ui.components.StatusGridCard
import com.example.ui.components.TelemetryLineChart
import com.example.ui.ChargingUiState
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusRed
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
fun DashboardScreen(
    device: Device?,
    latestReading: Reading?,
    secondsSinceLastUpdate: Long?,
    currentEpochSec: Long,
    charging: ChargingUiState?,
    onRequestCharging: (Boolean) -> Unit,
    backfillPercent: Int?,
    selectedRange: TimeRange,
    selectedMetric: ChartMetric,
    chartReadings: List<Reading>,
    chartLoading: Boolean,
    strings: AppStrings,
    onSelectRange: (TimeRange) -> Unit,
    onSelectMetric: (ChartMetric) -> Unit,
    onRefresh: () -> Unit,
    onChangeWifi: (Device) -> Unit,
    onOpenSettings: () -> Unit
) {
    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing
    ) { innerPadding ->
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            val reservedHeight = 54.dp +
                (if (backfillPercent != null) 60.dp else 0.dp) +
                180.dp +
                156.dp +
                60.dp
            val chartHeight = (maxHeight - reservedHeight).coerceAtLeast(290.dp)

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
            // Compact Header Bar
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = device?.name ?: strings.appName,
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        val label = when {
                            secondsSinceLastUpdate == null -> strings.awaitingSensorHint
                            secondsSinceLastUpdate < 60 -> strings.lastUpdatedSecondsAgo(secondsSinceLastUpdate)
                            else -> strings.lastUpdatedMinutesAgo(secondsSinceLastUpdate / 60)
                        }
                        Text(
                            text = label,
                            style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.testTag("last_updated_label")
                        )
                    }
                }

                Row {
                    IconButton(onClick = onRefresh, modifier = Modifier.testTag("refresh_button")) {
                        Icon(Icons.Rounded.Refresh, contentDescription = strings.refreshBtn)
                    }
                    IconButton(onClick = onOpenSettings, modifier = Modifier.testTag("settings_button")) {
                        Icon(Icons.Rounded.Settings, contentDescription = strings.settingsTitle)
                    }
                }
            }

            if (device != null) {
                DeviceConnectionStatus(device, charging?.connection?.isOnline, strings, onChangeWifi)
                ChargingControlCard(charging, strings, onRequestCharging)
            }

            if (backfillPercent != null) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = strings.syncingHistory(backfillPercent),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        LinearProgressIndicator(
                            progress = { (backfillPercent / 100f).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }
            }

            StatusGridCard(
                reading = latestReading?.takeIf {
                    secondsSinceLastUpdate != null && secondsSinceLastUpdate < SensorSnapshot.STALE_AFTER_SECONDS
                },
                strings = strings,
                modifier = Modifier.fillMaxWidth().height(88.dp)
            )

            SensorSnapshotGauges(charging?.sensorSnapshot, currentEpochSec, strings)

            // CHART CONTAINER: Time range selector & metric switcher
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(chartHeight),
                shape = RoundedCornerShape(22.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    // Metric Switcher
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        ChartMetric.entries.forEach { metric ->
                            val label = when (metric) {
                                ChartMetric.TVOC -> strings.metricTvoc
                                ChartMetric.MQ135 -> strings.metricMq135
                                ChartMetric.TEMPERATURE -> strings.metricTemp
                            }
                            FilterChip(
                                selected = selectedMetric == metric,
                                onClick = { onSelectMetric(metric) },
                                label = { Text(label, maxLines = 1) },
                                modifier = Modifier.testTag("metric_${metric.name.lowercase()}")
                            )
                        }
                    }

                    // Time Range Selector
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        TimeRange.entries.forEach { range ->
                            val label = when (range) {
                                TimeRange.HOUR -> strings.rangeHour
                                TimeRange.DAY -> strings.rangeDay
                                TimeRange.WEEK -> strings.rangeWeek
                                TimeRange.TWO_WEEKS -> strings.rangeTwoWeeks
                            }
                            FilterChip(
                                selected = selectedRange == range,
                                onClick = { onSelectRange(range) },
                                label = { Text(label, maxLines = 1, fontSize = 12.sp) },
                                modifier = Modifier.testTag("range_${range.apiValue}")
                            )
                        }
                    }

                    TelemetryLineChart(
                        readings = chartReadings,
                        metric = selectedMetric,
                        range = selectedRange,
                        isLoading = chartLoading,
                        strings = strings,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                    )
                }
            }
            }
        }
    }
}

@Composable
private fun SensorSnapshotGauges(snapshot: SensorSnapshot?, nowEpochSec: Long, strings: AppStrings) {
    val fresh = snapshot?.isStaleAt(nowEpochSec) == false
    Card(
        modifier = Modifier.fillMaxWidth().testTag("sensor_gauges"),
        shape = RoundedCornerShape(18.dp)
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(strings.sensorSnapshotTitle, style = MaterialTheme.typography.titleMedium)
            SensorSnapshotTiming(snapshot, nowEpochSec, strings)
            Row(Modifier.fillMaxWidth()) {
                val mq135 = snapshot?.mq135Raw?.toDouble()
                val tvoc = snapshot?.tvocPpb?.toDouble()
                val temperature = snapshot?.ambientTemperature
                SnapshotGauge(
                    strings.mq135Label, mq135, "ADC", 4095, Mq135Icon, "gauge_mq135",
                    if (fresh) mq135?.let(ThresholdsConfig::evaluateMq135) else null,
                    strings.sensorUnavailable, Modifier.weight(1f)
                )
                SnapshotGauge(
                    strings.tvocLabel, tvoc, "ppb", 3000, TvocIcon, "gauge_tvoc",
                    if (fresh) tvoc?.let(ThresholdsConfig::evaluateTvoc) else null,
                    strings.sensorUnavailable, Modifier.weight(1f)
                )
                SnapshotGauge(
                    strings.temperatureLabel, temperature, "°C", 60,
                    Icons.Rounded.Thermostat, "gauge_ambient_temperature",
                    if (fresh) temperature?.let(ThresholdsConfig::evaluateTemperature) else null,
                    strings.sensorUnavailable, Modifier.weight(1f)
                )
            }
        }
    }
}

@Composable
private fun SnapshotGauge(
    label: String,
    value: Double?,
    unit: String,
    scale: Int,
    icon: ImageVector,
    tag: String,
    level: SafetyLevel?,
    unavailable: String,
    modifier: Modifier
) {
    CircularTelemetryGauge(
        label = label,
        valueText = value?.let {
            if (unit == "°C") String.format(Locale.getDefault(), "%.1f", it) else it.toInt().toString()
        } ?: "--",
        unit = unit,
        progress = value?.let { (it / scale).toFloat().coerceIn(0f, 1f) } ?: 0f,
        level = level,
        icon = icon,
        rangeHint = "0–$scale $unit",
        awaitingHint = unavailable,
        hasValue = value != null,
        testTag = tag,
        modifier = modifier
    )
}

@Composable
private fun SensorSnapshotTiming(snapshot: SensorSnapshot?, nowEpochSec: Long, strings: AppStrings) {
    val sampleTime = snapshot?.sampleEpochSec?.let {
        DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.MEDIUM).format(Date(it * 1000L))
    }
    Text(
        sampleTime?.let(strings.sensorSampleTime) ?: strings.sensorSampleTimeUnknown,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant
    )
    if (snapshot?.isStaleAt(nowEpochSec) == true) {
        Text(
            strings.sensorSnapshotStale,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.testTag("stale_sensor_snapshot")
        )
    }
}

@Composable
internal fun SensorSnapshotCard(snapshot: SensorSnapshot?, nowEpochSec: Long, strings: AppStrings) {
    Card(
        modifier = Modifier.fillMaxWidth().testTag("sensor_snapshot"),
        shape = RoundedCornerShape(18.dp)
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(strings.sensorSnapshotTitle, style = MaterialTheme.typography.titleMedium)
            SensorSnapshotTiming(snapshot, nowEpochSec, strings)
            SensorSnapshotRow(
                strings.roomTempLabel,
                snapshot?.ambientTemperature?.let { String.format(Locale.getDefault(), "%.1f °C", it) },
                strings
            )
            SensorSnapshotRow(
                strings.batteryTempLabel,
                snapshot?.batteryTemperature?.let { String.format(Locale.getDefault(), "%.1f °C", it) },
                strings
            )
            SensorSnapshotRow(strings.mq135Label, snapshot?.mq135Raw?.let { "$it ADC" }, strings)
            SensorSnapshotRow(strings.tvocLabel, snapshot?.tvocPpb?.let { "$it ppb" }, strings)
        }
    }
}

@Composable
private fun SensorSnapshotRow(label: String, value: String?, strings: AppStrings) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Text(
            value ?: strings.sensorUnavailable,
            style = MaterialTheme.typography.bodyMedium,
            color = if (value == null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
        )
    }
}

@Composable
private fun ChargingControlCard(
    charging: ChargingUiState?,
    strings: AppStrings,
    onRequestCharging: (Boolean) -> Unit
) {
    val status = charging?.status
    val label = when (status?.reportedOn) {
        true -> strings.chargeOutputOn
        false -> strings.chargeOutputOff
        null -> strings.chargeOutputUnknown
    }
    Card(modifier = Modifier.fillMaxWidth().testTag("charging_control")) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(strings.chargingTitle, style = MaterialTheme.typography.titleMedium)
            Text(label, style = MaterialTheme.typography.bodyMedium)
            val detail = when {
                charging?.commandFailed == true -> strings.chargeCommandFailed
                charging?.sending == true -> strings.chargeSending
                status?.reportedOn != null && status.reportedOn != status.requestedOn -> strings.chargePending
                status?.reportedOn == false && !status.ready -> strings.chargeNotReady
                else -> null
            }
            if (detail != null) {
                Text(detail, style = MaterialTheme.typography.bodySmall)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = { onRequestCharging(false) },
                    enabled = charging?.sending != true,
                    modifier = Modifier.weight(1f)
                ) { Text(strings.chargeStop) }
                OutlinedButton(
                    onClick = { onRequestCharging(true) },
                    enabled = charging?.sending != true && status?.ready == true &&
                        status.reportedOn == false && !status.requestedOn,
                    modifier = Modifier.weight(1f)
                ) { Text(strings.chargeStart) }
            }
        }
    }
}

@Composable
private fun DeviceConnectionStatus(
    device: Device,
    isOnline: Boolean?,
    strings: AppStrings,
    onChangeWifi: (Device) -> Unit
) {
    val isOffline = isOnline == false
    val status = when (isOnline) {
        true -> strings.deviceOnlineBadge
        false -> strings.deviceOfflineBadge
        null -> strings.deviceConnectionUnknown
    }
    val tint = when (isOnline) {
        true -> StatusGreen
        false -> StatusRed
        null -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Surface(
        modifier = Modifier.fillMaxWidth().testTag(if (isOffline) "device_offline_badge" else "device_connection_status"),
        shape = RoundedCornerShape(16.dp),
        color = tint.copy(alpha = 0.10f),
        border = BorderStroke(1.dp, tint.copy(alpha = 0.4f))
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    if (isOffline) Icons.Rounded.WifiOff else Icons.Rounded.Wifi,
                    contentDescription = null,
                    tint = tint
                )
                Text(status, style = MaterialTheme.typography.titleSmall)
            }
            if (isOffline) {
                Text(strings.offlineDetails, style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = { onChangeWifi(device) }) {
                    Text(strings.changeWifi)
                }
            }
        }
    }
}
