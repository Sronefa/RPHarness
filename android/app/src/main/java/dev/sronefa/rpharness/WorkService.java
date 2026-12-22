package dev.sronefa.rpharness;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;

/** Keeps the app running while a reply streams, so locking the phone or switching apps does not lose it. */
public class WorkService extends Service {
    static final String WORK_CHANNEL = "work";
    static final String READY_CHANNEL = "ready";
    static final int WORK_ID = 41;
    static final int READY_ID = 42;
    private static final long MAX_MS = 15 * 60 * 1000L;
    private PowerManager.WakeLock lock;

    static void channels(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(WORK_CHANNEL, "Reply in progress", NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel(READY_CHANNEL, "Reply ready", NotificationManager.IMPORTANCE_DEFAULT));
    }

    static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        channels(this);
        String text = intent == null ? null : intent.getStringExtra("text");
        Notification n = new NotificationCompat.Builder(this, WORK_CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(text == null ? "Working…" : text)
            .setOngoing(true)
            .setContentIntent(openApp(this))
            .build();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(WORK_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(WORK_ID, n);
        } catch (Exception e) {
            Log.w("RPHarness", "Foreground service not allowed now", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (lock == null) {
            lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rpharness:reply");
            lock.setReferenceCounted(false);
        }
        lock.acquire(MAX_MS);
        return START_NOT_STICKY;
    }

    // Android 15 limits this kind of service to some hours a day.
    @Override
    public void onTimeout(int startId, int fgsType) { stopSelf(); }

    @Override
    public void onDestroy() {
        if (lock != null && lock.isHeld()) lock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
