package com.example.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.config.ThresholdsConfig
import com.example.i18n.AppStrings
import com.example.model.Reading
import com.example.model.SafetyLevel
import com.example.ui.theme.JetBrainsMono
import java.util.Locale

@Composable
fun BatteryElectricalGaugesCard(
    reading: Reading?,
    strings: AppStrings,
    modifier: Modifier = Modifier
) {
    val voltageVal = reading?.voltage
    val currentVal = reading?.current
    val healthVal = reading?.healthPercent

    val voltageLevel = voltageVal?.let { ThresholdsConfig.evaluateVoltage(it) }
    val currentLevel = currentVal?.let { ThresholdsConfig.evaluateCurrent(it) }
    val healthLevel = healthVal?.let { ThresholdsConfig.evaluateHealth(it) }

    val worstLevel = when {
        voltageLevel == SafetyLevel.RED || currentLevel == SafetyLevel.RED || healthLevel == SafetyLevel.RED ->
            SafetyLevel.RED
        voltageLevel == SafetyLevel.YELLOW || currentLevel == SafetyLevel.YELLOW || healthLevel == SafetyLevel.YELLOW ->
            SafetyLevel.YELLOW
        voltageLevel == SafetyLevel.GREEN || currentLevel == SafetyLevel.GREEN || healthLevel == SafetyLevel.GREEN ->
            SafetyLevel.GREEN
        else -> null
    }

    val borderColor = if (worstLevel != null) {
        safetyPalette(worstLevel).first.copy(alpha = 0.35f)
    } else {
        MaterialTheme.colorScheme.outlineVariant
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("card_electrical_gauges"),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, borderColor)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = strings.electricalTelemetryTitle,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )

            if (voltageVal == null && currentVal == null && healthVal == null) {
                Text(
                    strings.electricalTelemetryUnavailable,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                CircularTelemetryGauge(
                    label = strings.voltageLabel,
                    valueText = voltageVal?.let { String.format(Locale.US, "%.1f", it) } ?: "--",
                    unit = "V",
                    progress = ThresholdsConfig.voltageProgress(voltageVal),
                    level = voltageLevel,
                    icon = Icons.Rounded.Bolt,
                    rangeHint = "0–${ThresholdsConfig.BATTERY_VOLTAGE_MAX.toInt()}V",
                    awaitingHint = strings.sensorUnavailable,
                    hasValue = voltageVal != null,
                    testTag = "gauge_voltage",
                    modifier = Modifier.weight(1f)
                )

                CircularTelemetryGauge(
                    label = strings.currentLabel,
                    valueText = currentVal?.let { String.format(Locale.US, "%.1f", it) } ?: "--",
                    unit = "A",
                    progress = ThresholdsConfig.currentProgress(currentVal),
                    level = currentLevel,
                    icon = Icons.Rounded.Speed,
                    rangeHint = "0–${ThresholdsConfig.BATTERY_CURRENT_MAX.toInt()}A",
                    awaitingHint = strings.sensorUnavailable,
                    hasValue = currentVal != null,
                    testTag = "gauge_current",
                    modifier = Modifier.weight(1f)
                )

                CircularTelemetryGauge(
                    label = strings.healthLabel,
                    valueText = healthVal?.let { String.format(Locale.US, "%.0f", it) } ?: "--",
                    unit = "%",
                    progress = ThresholdsConfig.healthProgress(healthVal),
                    level = healthLevel,
                    icon = Icons.Rounded.BatteryChargingFull,
                    rangeHint = "SoH",
                    awaitingHint = strings.sensorUnavailable,
                    hasValue = healthVal != null,
                    testTag = "gauge_health",
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }
}

@Composable
fun CircularTelemetryGauge(
    label: String,
    valueText: String,
    unit: String,
    progress: Float,
    level: SafetyLevel?,
    icon: ImageVector,
    rangeHint: String,
    awaitingHint: String,
    hasValue: Boolean,
    testTag: String,
    modifier: Modifier = Modifier,
    ringSize: Dp = 74.dp,
    strokeWidth: Dp = 7.dp
) {
    val targetAccent = if (level != null) {
        safetyPalette(level).first
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant
    }
    val accentColor by animateColorAsState(
        targetValue = targetAccent,
        animationSpec = tween(durationMillis = 350, easing = FastOutSlowInEasing),
        label = "gaugeAccent"
    )
    val animatedProgress by animateFloatAsState(
        targetValue = progress.coerceIn(0f, 1f),
        animationSpec = tween(durationMillis = 550, easing = FastOutSlowInEasing),
        label = "gaugeProgress"
    )
    val trackColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)
    val innerGlowColor = accentColor.copy(alpha = if (hasValue) 0.08f else 0.02f)

    val a11yDescription = if (hasValue) {
        "$label: $valueText $unit"
    } else {
        "$label: $awaitingHint"
    }

    Column(
        modifier = modifier
            .testTag(testTag)
            .semantics(mergeDescendants = true) {
                contentDescription = a11yDescription
            }
            .padding(horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Box(
            modifier = Modifier.size(ringSize),
            contentAlignment = Alignment.Center
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val strokePx = strokeWidth.toPx()
                val diameter = size.minDimension - strokePx
                val topLeft = Offset(
                    x = (size.width - diameter) / 2f,
                    y = (size.height - diameter) / 2f
                )
                val arcSize = Size(diameter, diameter)

                // Soft inner radial backdrop
                drawCircle(
                    color = innerGlowColor,
                    radius = (diameter - strokePx) / 2f
                )

                // Background circular track
                drawArc(
                    color = trackColor,
                    startAngle = 0f,
                    sweepAngle = 360f,
                    useCenter = false,
                    topLeft = topLeft,
                    size = arcSize,
                    style = Stroke(width = strokePx, cap = StrokeCap.Round)
                )

                // Active animated circular progress arc
                if (animatedProgress > 0.005f) {
                    val sweep = (animatedProgress * 360f).coerceIn(1f, 360f)
                    drawArc(
                        brush = Brush.sweepGradient(
                            colors = listOf(
                                accentColor.copy(alpha = 0.72f),
                                accentColor,
                                accentColor
                            )
                        ),
                        startAngle = -90f,
                        sweepAngle = sweep,
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = strokePx, cap = StrokeCap.Round)
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.Center
            ) {
                Text(
                    text = valueText,
                    fontFamily = JetBrainsMono,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                    color = if (hasValue) accentColor else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
                if (hasValue && unit.isNotEmpty()) {
                    Spacer(Modifier.width(1.dp))
                    Text(
                        text = unit,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 1.dp),
                        maxLines = 1
                    )
                }
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (hasValue) accentColor else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(13.dp)
            )
            Spacer(Modifier.width(3.dp))
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium.copy(
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold
                ),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }

        Text(
            text = if (hasValue) rangeHint else awaitingHint,
            style = MaterialTheme.typography.bodyMedium.copy(fontSize = 10.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
