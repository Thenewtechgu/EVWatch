package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.config.ThresholdsConfig
import com.example.i18n.AppStrings
import com.example.model.ChartMetric
import com.example.model.Device
import com.example.model.Reading
import com.example.model.TimeRange
import com.example.ui.components.BatteryElectricalGaugesCard
import com.example.ui.components.Mq135Icon
import com.example.ui.components.SingleMetricCard
import com.example.ui.components.StatusGridCard
import com.example.ui.components.TelemetryLineChart
import com.example.ui.components.TemperaturePairCard
import com.example.ui.components.TvocIcon
import com.example.ui.components.formatMetricInt
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusRed

@Composable
fun DashboardScreen(
    device: Device?,
    latestReading: Reading?,
    secondsSinceLastUpdate: Long?,
    isDeviceOffline: Boolean,
    isRealtimeConnected: Boolean,
    backfillPercent: Int?,
    selectedRange: TimeRange,
    selectedMetric: ChartMetric,
    chartReadings: List<Reading>,
    chartLoading: Boolean,
    strings: AppStrings,
    onSelectRange: (TimeRange) -> Unit,
    onSelectMetric: (ChartMetric) -> Unit,
    onRefresh: () -> Unit,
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
            val isWide = maxWidth >= 600.dp
            val topGridHeight = if (isWide) 96.dp else 176.dp
            val reservedHeight = 54.dp +
                (if (backfillPercent != null) 60.dp else 0.dp) +
                topGridHeight +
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
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .background(
                                    color = if (isRealtimeConnected) StatusGreen else MaterialTheme.colorScheme.outline,
                                    shape = CircleShape
                                )
                        )
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        if (secondsSinceLastUpdate != null) {
                            val label = if (secondsSinceLastUpdate < 60) {
                                strings.lastUpdatedSecondsAgo(secondsSinceLastUpdate)
                            } else {
                                strings.lastUpdatedMinutesAgo(secondsSinceLastUpdate / 60)
                            }
                            Text(
                                text = label,
                                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.testTag("last_updated_label")
                            )
                        }
                        if (isDeviceOffline) {
                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = StatusRed.copy(alpha = 0.14f),
                                border = BorderStroke(1.dp, StatusRed.copy(alpha = 0.4f)),
                                modifier = Modifier.testTag("device_offline_badge")
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.WifiOff,
                                        contentDescription = null,
                                        tint = StatusRed,
                                        modifier = Modifier.size(12.dp)
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        text = strings.deviceOfflineBadge,
                                        style = MaterialTheme.typography.labelMedium.copy(fontSize = 11.sp),
                                        color = StatusRed
                                    )
                                }
                            }
                        }
                    }
                }

                Row {
                    IconButton(onClick = onRefresh, modifier = Modifier.testTag("refresh_button")) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "Refresh")
                    }
                    IconButton(onClick = onOpenSettings, modifier = Modifier.testTag("settings_button")) {
                        Icon(Icons.Rounded.Settings, contentDescription = strings.settingsTitle)
                    }
                }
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

            // TOP SECTION: 4 cards in 2x2 grid on phones, 1x4 row on wide screens
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(topGridHeight)
            ) {
                if (isWide) {
                    Row(
                        modifier = Modifier.fillMaxSize(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        StatusGridCard(
                            reading = latestReading,
                            strings = strings,
                            modifier = Modifier.weight(1f).fillMaxSize()
                        )
                        SingleMetricCard(
                            title = strings.mq135Label,
                            valueText = formatMetricInt(latestReading?.mq135),
                            unit = "idx",
                            level = latestReading?.let { ThresholdsConfig.evaluateMq135(it.mq135) },
                            icon = Mq135Icon,
                            testTag = "card_mq135",
                            modifier = Modifier.weight(1f).fillMaxSize()
                        )
                        SingleMetricCard(
                            title = strings.tvocLabel,
                            valueText = formatMetricInt(latestReading?.tvocs),
                            unit = "ppb",
                            level = latestReading?.let { ThresholdsConfig.evaluateTvoc(it.tvocs) },
                            icon = TvocIcon,
                            testTag = "card_tvoc",
                            modifier = Modifier.weight(1f).fillMaxSize()
                        )
                        TemperaturePairCard(
                            reading = latestReading,
                            strings = strings,
                            modifier = Modifier.weight(1f).fillMaxSize()
                        )
                    }
                } else {
                    Column(
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            StatusGridCard(
                                reading = latestReading,
                                strings = strings,
                                modifier = Modifier.weight(1f).fillMaxSize()
                            )
                            SingleMetricCard(
                                title = strings.mq135Label,
                                valueText = formatMetricInt(latestReading?.mq135),
                                unit = "idx",
                                level = latestReading?.let { ThresholdsConfig.evaluateMq135(it.mq135) },
                                icon = Mq135Icon,
                                testTag = "card_mq135",
                                modifier = Modifier.weight(1f).fillMaxSize()
                            )
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .weight(1f),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            SingleMetricCard(
                                title = strings.tvocLabel,
                                valueText = formatMetricInt(latestReading?.tvocs),
                                unit = "ppb",
                                level = latestReading?.let { ThresholdsConfig.evaluateTvoc(it.tvocs) },
                                icon = TvocIcon,
                                testTag = "card_tvoc",
                                modifier = Modifier.weight(1f).fillMaxSize()
                            )
                            TemperaturePairCard(
                                reading = latestReading,
                                strings = strings,
                                modifier = Modifier.weight(1f).fillMaxSize()
                            )
                        }
                    }
                }
            }

            // REAL-TIME ELECTRICAL & HEALTH CIRCULAR GAUGES
            BatteryElectricalGaugesCard(
                reading = latestReading,
                strings = strings
            )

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
