package com.example.ui.components

import androidx.compose.animation.animateColor
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.rounded.Air
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.LocalFireDepartment
import androidx.compose.material.icons.rounded.Science
import androidx.compose.material.icons.rounded.Thermostat
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.config.ThresholdsConfig
import com.example.i18n.AppStrings
import com.example.model.Reading
import com.example.model.SafetyLevel
import com.example.ui.theme.JetBrainsMono
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusGreenContainerDark
import com.example.ui.theme.StatusGreenContainerLight
import com.example.ui.theme.StatusRed
import com.example.ui.theme.StatusRedContainerDark
import com.example.ui.theme.StatusRedContainerLight
import com.example.ui.theme.StatusYellow
import com.example.ui.theme.StatusYellowContainerDark
import com.example.ui.theme.StatusYellowContainerLight
import java.util.Locale

@Composable
fun safetyPalette(level: SafetyLevel): Pair<Color, Color> {
    val dark = isSystemInDarkTheme()
    return when (level) {
        SafetyLevel.GREEN -> StatusGreen to if (dark) StatusGreenContainerDark else StatusGreenContainerLight
        SafetyLevel.YELLOW -> StatusYellow to if (dark) StatusYellowContainerDark else StatusYellowContainerLight
        SafetyLevel.RED -> StatusRed to if (dark) StatusRedContainerDark else StatusRedContainerLight
    }
}

@Composable
fun StatusGridCard(
    reading: Reading?,
    strings: AppStrings,
    modifier: Modifier = Modifier
) {
    val statusCode = reading?.status ?: 1
    val level = if (reading == null) null else ThresholdsConfig.evaluateStatus(statusCode)
    val isFire = reading != null && statusCode == 3

    val infiniteTransition = rememberInfiniteTransition(label = "firePulse")
    val pulseAlpha by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 0.45f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 550, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "fireAlpha"
    )
    val pulseBorder by infiniteTransition.animateColor(
        initialValue = StatusRed,
        targetValue = StatusRed.copy(alpha = 0.35f),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 550, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "fireBorder"
    )

    val (accentColor, containerBg) = if (level != null) {
        safetyPalette(level)
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surface
    }

    val statusText = when {
        reading == null -> "--"
        statusCode == 3 -> strings.statusFire
        statusCode == 2 -> strings.statusWarning
        else -> strings.statusNormal
    }
    val statusIcon: ImageVector = when {
        statusCode == 3 -> Icons.Rounded.LocalFireDepartment
        statusCode == 2 -> Icons.Rounded.WarningAmber
        else -> Icons.Rounded.CheckCircle
    }

    Card(
        modifier = modifier
            .testTag("card_status")
            .graphicsLayer { alpha = if (isFire) pulseAlpha else 1f },
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (level != null) containerBg.copy(alpha = 0.55f) else MaterialTheme.colorScheme.surface
        ),
        border = BorderStroke(
            width = if (isFire) 2.dp else 1.dp,
            color = if (isFire) pulseBorder else accentColor.copy(alpha = 0.35f)
        )
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(12.dp),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = strings.statusLabel,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Icon(
                    imageVector = statusIcon,
                    contentDescription = statusText,
                    tint = accentColor,
                    modifier = Modifier.size(18.dp)
                )
            }
            Text(
                text = statusText,
                style = MaterialTheme.typography.titleLarge.copy(
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp
                ),
                color = accentColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
fun SingleMetricCard(
    title: String,
    valueText: String,
    unit: String,
    level: SafetyLevel?,
    icon: ImageVector,
    testTag: String,
    modifier: Modifier = Modifier
) {
    val (accentColor, containerBg) = if (level != null) {
        safetyPalette(level)
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant to MaterialTheme.colorScheme.surface
    }

    Card(
        modifier = modifier.testTag(testTag),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (level != null) containerBg.copy(alpha = 0.35f) else MaterialTheme.colorScheme.surface
        ),
        border = BorderStroke(1.dp, accentColor.copy(alpha = 0.3f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(12.dp),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Icon(
                    imageVector = icon,
                    contentDescription = title,
                    tint = accentColor,
                    modifier = Modifier.size(18.dp)
                )
            }
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    text = valueText,
                    fontFamily = JetBrainsMono,
                    fontWeight = FontWeight.Bold,
                    fontSize = 20.sp,
                    color = accentColor,
                    maxLines = 1
                )
                if (unit.isNotEmpty() && valueText != "--") {
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = unit,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 2.dp)
                    )
                }
            }
        }
    }
}

@Composable
fun TemperaturePairCard(
    reading: Reading?,
    strings: AppStrings,
    modifier: Modifier = Modifier
) {
    val batteryLevel = reading?.let { ThresholdsConfig.evaluateTemperature(it.temp) }
    val roomLevel = reading?.let { ThresholdsConfig.evaluateTemperature(it.rTemp) }

    val batteryColor = batteryLevel?.let { safetyPalette(it).first } ?: MaterialTheme.colorScheme.onSurfaceVariant
    val roomColor = roomLevel?.let { safetyPalette(it).first } ?: MaterialTheme.colorScheme.onSurfaceVariant

    val worstLevel = when {
        batteryLevel == SafetyLevel.RED || roomLevel == SafetyLevel.RED -> SafetyLevel.RED
        batteryLevel == SafetyLevel.YELLOW || roomLevel == SafetyLevel.YELLOW -> SafetyLevel.YELLOW
        batteryLevel == SafetyLevel.GREEN && roomLevel == SafetyLevel.GREEN -> SafetyLevel.GREEN
        else -> null
    }
    val (borderColor, containerBg) = if (worstLevel != null) {
        safetyPalette(worstLevel)
    } else {
        MaterialTheme.colorScheme.outlineVariant to MaterialTheme.colorScheme.surface
    }

    Card(
        modifier = modifier.testTag("card_temperature"),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (worstLevel != null) containerBg.copy(alpha = 0.25f) else MaterialTheme.colorScheme.surface
        ),
        border = BorderStroke(1.dp, borderColor.copy(alpha = 0.3f))
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(12.dp),
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = strings.temperatureLabel,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Icon(
                    imageVector = Icons.Rounded.Thermostat,
                    contentDescription = strings.temperatureLabel,
                    tint = borderColor,
                    modifier = Modifier.size(18.dp)
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Bottom
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = strings.batteryTempLabel,
                        style = MaterialTheme.typography.bodyMedium.copy(fontSize = 11.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1
                    )
                    Text(
                        text = reading?.let { String.format(Locale.US, "%.1f°", it.temp) } ?: "--",
                        fontFamily = JetBrainsMono,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                        color = batteryColor,
                        maxLines = 1
                    )
                }
                Spacer(Modifier.width(6.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = strings.roomTempLabel,
                        style = MaterialTheme.typography.bodyMedium.copy(fontSize = 11.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1
                    )
                    Text(
                        text = reading?.let { String.format(Locale.US, "%.1f°", it.rTemp) } ?: "--",
                        fontFamily = JetBrainsMono,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                        color = roomColor,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

fun formatMetricInt(value: Double?): String =
    value?.let { String.format(Locale.US, "%.0f", it) } ?: "--"

val Mq135Icon: ImageVector = Icons.Rounded.Air
val TvocIcon: ImageVector = Icons.Rounded.Science
