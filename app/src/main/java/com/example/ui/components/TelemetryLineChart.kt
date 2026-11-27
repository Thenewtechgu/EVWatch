package com.example.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ShowChart
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.config.ThresholdsConfig
import com.example.i18n.AppStrings
import com.example.model.ChartMetric
import com.example.model.Reading
import com.example.model.TimeRange
import com.example.ui.theme.ChartPrimaryLine
import com.example.ui.theme.ChartSecondaryLine
import com.example.ui.theme.JetBrainsMono
import com.example.ui.theme.StatusRed
import com.example.ui.theme.StatusYellow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@Composable
fun TelemetryLineChart(
    readings: List<Reading>,
    metric: ChartMetric,
    range: TimeRange,
    isLoading: Boolean,
    strings: AppStrings,
    modifier: Modifier = Modifier
) {
    var selectedIndex by remember(readings, metric, range) { mutableStateOf<Int?>(null) }
    val textMeasurer = rememberTextMeasurer()

    val (yellowThreshold, redThreshold) = when (metric) {
        ChartMetric.TVOC -> ThresholdsConfig.TVOC_YELLOW to ThresholdsConfig.TVOC_RED
        ChartMetric.MQ135 -> ThresholdsConfig.MQ135_YELLOW to ThresholdsConfig.MQ135_RED
        ChartMetric.TEMPERATURE -> ThresholdsConfig.TEMP_YELLOW to ThresholdsConfig.TEMP_RED
    }

    val gridColor = MaterialTheme.colorScheme.outlineVariant
    val axisTextColor = MaterialTheme.colorScheme.onSurfaceVariant

    Column(modifier = modifier.fillMaxSize()) {
        // Legend row
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (metric == ChartMetric.TEMPERATURE) {
                LegendDot(color = ChartPrimaryLine, label = "${strings.batteryTempLabel} (°C)")
                LegendDot(color = ChartSecondaryLine, label = "${strings.roomTempLabel} (°C)")
            } else {
                LegendDot(
                    color = ChartPrimaryLine,
                    label = if (metric == ChartMetric.TVOC) strings.metricTvoc else strings.metricMq135
                )
            }
            Spacer(Modifier.weight(1f))
            LegendDash(color = StatusYellow, label = "${yellowThreshold.toInt()}")
            LegendDash(color = StatusRed, label = "${redThreshold.toInt()}")
        }

        // Selected tooltip banner when user taps/drags chart
        val hoveredReading = selectedIndex?.let { readings.getOrNull(it) }
        if (hoveredReading != null) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = formatTooltipTime(hoveredReading.tsEpochMs, range),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = when (metric) {
                            ChartMetric.TVOC -> "${strings.metricTvoc}: ${String.format(Locale.US, "%.0f", hoveredReading.tvocs)}"
                            ChartMetric.MQ135 -> "${strings.metricMq135}: ${String.format(Locale.US, "%.0f", hoveredReading.mq135)}"
                            ChartMetric.TEMPERATURE ->
                                "${strings.batteryTempLabel} ${String.format(Locale.US, "%.1f°C", hoveredReading.temp)}  •  " +
                                    "${strings.roomTempLabel} ${String.format(Locale.US, "%.1f°C", hoveredReading.rTemp)}"
                        },
                        fontFamily = JetBrainsMono,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentAlignment = Alignment.Center
        ) {
            when {
                isLoading && readings.isEmpty() -> {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = strings.loadingChart,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                readings.isEmpty() -> {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(24.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.ShowChart,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(40.dp)
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = strings.noDataYet,
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = strings.noDataHint,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center
                        )
                    }
                }
                else -> {
                    val primaryValues = remember(readings, metric) {
                        readings.map {
                            when (metric) {
                                ChartMetric.TVOC -> it.tvocs
                                ChartMetric.MQ135 -> it.mq135
                                ChartMetric.TEMPERATURE -> it.temp
                            }
                        }
                    }
                    val secondaryValues = remember(readings, metric) {
                        if (metric == ChartMetric.TEMPERATURE) readings.map { it.rTemp } else emptyList()
                    }

                    val allValues = primaryValues + secondaryValues + listOf(yellowThreshold, redThreshold)
                    val rawMin = if (metric == ChartMetric.TEMPERATURE) min(0.0, allValues.min()) else 0.0
                    val rawMax = max(allValues.max(), redThreshold * 1.1)
                    val ySpan = (rawMax - rawMin).coerceAtLeast(10.0)

                    Canvas(
                        modifier = Modifier
                            .fillMaxSize()
                            .pointerInput(readings) {
                                detectTapGestures { offset ->
                                    if (readings.isNotEmpty()) {
                                        val leftPad = 48.dp.toPx()
                                        val plotW = (size.width - leftPad - 12.dp.toPx()).coerceAtLeast(1f)
                                        val ratio = ((offset.x - leftPad) / plotW).coerceIn(0f, 1f)
                                        selectedIndex = (ratio * (readings.size - 1)).roundToInt()
                                    }
                                }
                            }
                            .pointerInput(readings) {
                                detectHorizontalDragGestures { change, _ ->
                                    if (readings.isNotEmpty()) {
                                        val leftPad = 48.dp.toPx()
                                        val plotW = (size.width - leftPad - 12.dp.toPx()).coerceAtLeast(1f)
                                        val ratio = ((change.position.x - leftPad) / plotW).coerceIn(0f, 1f)
                                        selectedIndex = (ratio * (readings.size - 1)).roundToInt()
                                    }
                                }
                            }
                    ) {
                        val leftPad = 48.dp.toPx()
                        val rightPad = 12.dp.toPx()
                        val topPad = 12.dp.toPx()
                        val bottomPad = 26.dp.toPx()
                        val plotW = (size.width - leftPad - rightPad).coerceAtLeast(1f)
                        val plotH = (size.height - topPad - bottomPad).coerceAtLeast(1f)

                        fun yFor(value: Double): Float {
                            val norm = ((value - rawMin) / ySpan).toFloat().coerceIn(0f, 1f)
                            return topPad + plotH * (1f - norm)
                        }

                        fun xFor(index: Int): Float {
                            if (readings.size <= 1) return leftPad + plotW / 2f
                            return leftPad + (index.toFloat() / (readings.size - 1)) * plotW
                        }

                        // Horizontal grid lines + Y-axis labels
                        val gridSteps = 4
                        for (i in 0..gridSteps) {
                            val v = rawMin + (ySpan * i / gridSteps)
                            val y = yFor(v)
                            drawLine(
                                color = gridColor.copy(alpha = 0.55f),
                                start = Offset(leftPad, y),
                                end = Offset(leftPad + plotW, y),
                                strokeWidth = 1.dp.toPx()
                            )
                            drawAxisLabel(
                                textMeasurer = textMeasurer,
                                text = String.format(Locale.US, "%.0f", v),
                                color = axisTextColor,
                                topLeft = Offset(2.dp.toPx(), y - 8.dp.toPx())
                            )
                        }

                        // Dashed threshold lines (Yellow & Red)
                        val dashEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 10f), 0f)
                        val yellowY = yFor(yellowThreshold)
                        drawLine(
                            color = StatusYellow.copy(alpha = 0.85f),
                            start = Offset(leftPad, yellowY),
                            end = Offset(leftPad + plotW, yellowY),
                            strokeWidth = 1.5.dp.toPx(),
                            pathEffect = dashEffect
                        )
                        val redY = yFor(redThreshold)
                        drawLine(
                            color = StatusRed.copy(alpha = 0.85f),
                            start = Offset(leftPad, redY),
                            end = Offset(leftPad + plotW, redY),
                            strokeWidth = 1.5.dp.toPx(),
                            pathEffect = dashEffect
                        )

                        // Primary line path + subtle gradient fill
                        val linePath = Path()
                        val fillPath = Path()
                        primaryValues.forEachIndexed { idx, v ->
                            val x = xFor(idx)
                            val y = yFor(v)
                            if (idx == 0) {
                                linePath.moveTo(x, y)
                                fillPath.moveTo(x, topPad + plotH)
                                fillPath.lineTo(x, y)
                            } else {
                                linePath.lineTo(x, y)
                                fillPath.lineTo(x, y)
                            }
                            if (idx == primaryValues.lastIndex) {
                                fillPath.lineTo(x, topPad + plotH)
                                fillPath.close()
                            }
                        }

                        if (primaryValues.size > 1) {
                            drawPath(
                                path = fillPath,
                                brush = Brush.verticalGradient(
                                    colors = listOf(
                                        ChartPrimaryLine.copy(alpha = 0.22f),
                                        ChartPrimaryLine.copy(alpha = 0.0f)
                                    ),
                                    startY = topPad,
                                    endY = topPad + plotH
                                )
                            )
                            drawPath(
                                path = linePath,
                                color = ChartPrimaryLine,
                                style = Stroke(
                                    width = 2.5.dp.toPx(),
                                    cap = StrokeCap.Round,
                                    join = StrokeJoin.Round
                                )
                            )
                        } else if (primaryValues.size == 1) {
                            drawCircle(
                                color = ChartPrimaryLine,
                                radius = 4.dp.toPx(),
                                center = Offset(xFor(0), yFor(primaryValues[0]))
                            )
                        }

                        // Secondary line for Room Temp
                        if (secondaryValues.size > 1) {
                            val secPath = Path()
                            secondaryValues.forEachIndexed { idx, v ->
                                val x = xFor(idx)
                                val y = yFor(v)
                                if (idx == 0) secPath.moveTo(x, y) else secPath.lineTo(x, y)
                            }
                            drawPath(
                                path = secPath,
                                color = ChartSecondaryLine,
                                style = Stroke(
                                    width = 2.2.dp.toPx(),
                                    cap = StrokeCap.Round,
                                    join = StrokeJoin.Round
                                )
                            )
                        }

                        // X-axis start/mid/end time labels
                        val labelIndices = if (readings.size >= 3) {
                            listOf(0, readings.size / 2, readings.lastIndex)
                        } else if (readings.size == 2) {
                            listOf(0, 1)
                        } else {
                            listOf(0)
                        }
                        labelIndices.forEach { idx ->
                            val lbl = formatAxisTime(readings[idx].tsEpochMs, range)
                            val x = xFor(idx)
                            val xOffset = when (idx) {
                                0 -> x
                                readings.lastIndex -> (x - 32.dp.toPx()).coerceAtLeast(leftPad)
                                else -> x - 16.dp.toPx()
                            }
                            drawAxisLabel(
                                textMeasurer = textMeasurer,
                                text = lbl,
                                color = axisTextColor,
                                topLeft = Offset(xOffset, topPad + plotH + 6.dp.toPx())
                            )
                        }

                        // Active crosshair + highlighted point
                        selectedIndex?.let { sel ->
                            if (sel in readings.indices) {
                                val cx = xFor(sel)
                                val cy = yFor(primaryValues[sel])
                                drawLine(
                                    color = axisTextColor.copy(alpha = 0.45f),
                                    start = Offset(cx, topPad),
                                    end = Offset(cx, topPad + plotH),
                                    strokeWidth = 1.dp.toPx()
                                )
                                drawCircle(
                                    color = ChartPrimaryLine,
                                    radius = 5.dp.toPx(),
                                    center = Offset(cx, cy)
                                )
                                if (secondaryValues.isNotEmpty()) {
                                    drawCircle(
                                        color = ChartSecondaryLine,
                                        radius = 5.dp.toPx(),
                                        center = Offset(cx, yFor(secondaryValues[sel]))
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

private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawAxisLabel(
    textMeasurer: TextMeasurer,
    text: String,
    color: Color,
    topLeft: Offset
) {
    drawText(
        textMeasurer = textMeasurer,
        text = text,
        topLeft = topLeft,
        style = TextStyle(
            fontFamily = JetBrainsMono,
            fontSize = 10.sp,
            color = color
        )
    )
}

@Composable
private fun LegendDot(color: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .background(color, CircleShape)
        )
        Spacer(Modifier.width(5.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium.copy(fontSize = 11.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun LegendDash(color: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .width(12.dp)
                .height(2.dp)
                .border(1.dp, color)
        )
        Spacer(Modifier.width(4.dp))
        Text(
            text = label,
            fontFamily = JetBrainsMono,
            fontSize = 10.sp,
            color = color
        )
    }
}

private fun formatAxisTime(epochMs: Long, range: TimeRange): String {
    val pattern = when (range) {
        TimeRange.HOUR, TimeRange.DAY -> "HH:mm"
        TimeRange.WEEK, TimeRange.TWO_WEEKS -> "dd/MM"
    }
    return SimpleDateFormat(pattern, Locale.getDefault()).format(Date(epochMs))
}

private fun formatTooltipTime(epochMs: Long, range: TimeRange): String {
    val pattern = when (range) {
        TimeRange.HOUR, TimeRange.DAY -> "HH:mm:ss"
        TimeRange.WEEK, TimeRange.TWO_WEEKS -> "dd/MM HH:mm"
    }
    return SimpleDateFormat(pattern, Locale.getDefault()).format(Date(epochMs))
}
