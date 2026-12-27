package org.museswitcher.android.data

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.museswitcher.android.MainActivity
import org.museswitcher.android.R
import org.museswitcher.android.ui.UiLocale

/**
 * Posts lightweight Android notifications when a background or non-active Muse account
 * finishes generating a reply or needs tool permission approval.
 */
object MuseNotificationHelper {
    const val CHANNEL_ID = "muse_status_alerts"
    const val EXTRA_ACCOUNT_ID = "extra_account_id"

    fun ensureChannel(context: Context, locale: UiLocale) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val name = "Muse Task & Approval Alerts"
        val desc = "Notifies when a Muse account finishes responding or needs tool approval."
        val ch = NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = desc
        }
        nm.createNotificationChannel(ch)
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun notifyAccountEvent(
        context: Context,
        accountId: String,
        alias: String,
        isApproval: Boolean,
        locale: UiLocale,
    ) {
        if (!hasNotificationPermission(context)) return
        ensureChannel(context, locale)
        val title = if (isApproval) {
            "$alias needs permission approval"
        } else {
            "$alias finished replying"
        }
        val body = if (isApproval) {
            "Tap to open Muse Manager and review the request."
        } else {
            "Tap to return to this account's conversation."
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_ACCOUNT_ID, accountId)
        }
        val reqCode = (accountId.hashCode() and 0x7FFFFFFF)
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pendingIntent = PendingIntent.getActivity(context, reqCode, intent, piFlags)

        val notif = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_muse)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(reqCode, notif)
        } catch (_: SecurityException) {
            // Permission revoked at runtime
        }
    }
}
