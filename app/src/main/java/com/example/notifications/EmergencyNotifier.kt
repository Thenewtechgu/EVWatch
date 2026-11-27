package com.example.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R
import com.example.i18n.AppLanguage
import com.example.model.Reading
import java.util.Locale

class EmergencyNotifier(private val context: Context) {

    private var lastAlertStatus: Int = 1
    private var lastAlertTimeMs: Long = 0L

    fun notifyIfEmergency(deviceName: String, reading: Reading, language: AppLanguage) {
        if (reading.status != 2 && reading.status != 3) {
            lastAlertStatus = 1
            return
        }

        val now = System.currentTimeMillis()
        // Always escalate immediately on Fire (3); otherwise throttle repeats to 30s
        val shouldNotify = (reading.status > lastAlertStatus) || (now - lastAlertTimeMs > 30_000L)
        if (!shouldNotify) return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "BatterySafe Emergency Alerts",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Critical battery overheating, gas, and fire alerts"
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }

        val isFire = reading.status == 3
        val title = when (language) {
            AppLanguage.EN -> if (isFire) "FIRE ALERT: $deviceName" else "Battery Warning: $deviceName"
            AppLanguage.VI -> if (isFire) "CẢNH BÁO CHÁY NỔ: $deviceName" else "Cảnh báo pin: $deviceName"
        }
        val metrics = String.format(
            Locale.US,
            "Pin %.1f°C · MQ135 %.0f · TVOC %.0f ppb",
            reading.temp,
            reading.mq135,
            reading.tvocs
        )
        val body = when (language) {
            AppLanguage.EN -> if (isFire) "Emergency! Disconnect battery immediately. $metrics" else "Abnormal threshold detected. $metrics"
            AppLanguage.VI -> if (isFire) "Khẩn cấp! Ngắt kết nối pin ngay lập tức. $metrics" else "Chỉ số vượt ngưỡng an toàn. $metrics"
        }

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher_round)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        manager.notify(NOTIFICATION_ID, notification)
        lastAlertStatus = reading.status
        lastAlertTimeMs = now
    }

    companion object {
        private const val CHANNEL_ID = "batterysafe_emergency"
        private const val NOTIFICATION_ID = 2003
    }
}
