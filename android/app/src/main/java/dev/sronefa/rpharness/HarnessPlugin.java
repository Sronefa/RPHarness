package dev.sronefa.rpharness;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Reaches beyond the app: files anywhere on the phone, the Android shell, and Termux.
 * There is no sandbox on purpose; Android's own permissions are the only limits.
 */
@CapacitorPlugin(
    name = "Harness",
    permissions = {
        @Permission(alias = "termux", strings = { "com.termux.permission.RUN_COMMAND" }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class HarnessPlugin extends Plugin {
    private static final String TERMUX = "com.termux";
    private static final String TERMUX_PREFIX = "/data/data/com.termux/files/usr";
    private static final String TERMUX_HOME = "/data/data/com.termux/files/home";
    private static final AtomicInteger NEXT_ID = new AtomicInteger(1000);
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Handler main = new Handler(Looper.getMainLooper());

    // ---------- status ----------

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("sdk", Build.VERSION.SDK_INT);
        r.put("device", Build.MANUFACTURER + " " + Build.MODEL);
        r.put("filesDir", getContext().getFilesDir().getAbsolutePath());
        r.put("workspaceDir", new File(getContext().getFilesDir(), "workspace").getAbsolutePath());
        r.put("externalStorage", Environment.getExternalStorageDirectory().getAbsolutePath());
        r.put("allFilesAccess", hasAllFiles());
        r.put("termuxInstalled", termuxInstalled());
        r.put("termuxPermission", getPermissionState("termux") == PermissionState.GRANTED);
        call.resolve(r);
    }

    // ---------- replies with the screen off ----------

    private final Runnable stopWork = () -> getContext().stopService(new Intent(getContext(), WorkService.class));

    /** Starts the foreground service that keeps a streaming reply alive. */
    @PluginMethod
    public void beginWork(PluginCall call) {
        main.removeCallbacks(stopWork);
        try {
            getContext().startService(new Intent(getContext(), WorkService.class).putExtra("text", call.getString("text", "Working…")));
        } catch (Exception e) {
            call.reject("The background service could not start: " + e.getMessage());
            return;
        }
        // Ask once for notifications (Android 13+); without them replies still finish in the background.
        android.content.SharedPreferences prefs = getContext().getSharedPreferences("harness", Context.MODE_PRIVATE);
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED && !prefs.getBoolean("askedNotifications", false)) {
            prefs.edit().putBoolean("askedNotifications", true).apply();
            requestPermissionForAlias("notifications", call, "notificationsDone");
            return;
        }
        call.resolve();
    }

    @PermissionCallback
    private void notificationsDone(PluginCall call) { call.resolve(); }

    /** The reply ended. The service stays a little longer, for the next speaker of a group or a summary. */
    @PluginMethod
    public void endWork(PluginCall call) {
        main.removeCallbacks(stopWork);
        main.postDelayed(stopWork, 20000);
        if (Boolean.TRUE.equals(call.getBoolean("notify", false))) {
            Context c = getContext();
            WorkService.channels(c);
            android.app.Notification n = new androidx.core.app.NotificationCompat.Builder(c, WorkService.READY_CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle(call.getString("title", "Reply ready"))
                .setContentText(call.getString("text", ""))
                .setAutoCancel(true)
                .setContentIntent(WorkService.openApp(c))
                .build();
            try { c.getSystemService(android.app.NotificationManager.class).notify(WorkService.READY_ID, n); }
            catch (SecurityException ignored) { /* notifications are off */ }
        }
        call.resolve();
    }

    // ---------- the phone's own voices ----------

    private TextToSpeech tts;
    private boolean ttsReady;
    private final java.util.List<Runnable> ttsWaiting = new java.util.ArrayList<>();
    private final Map<String, PluginCall> speaking = new ConcurrentHashMap<>();
    private final AtomicInteger speechIds = new AtomicInteger();

    /** Starts the speech engine once, then runs the work on the main thread. */
    private void withTts(PluginCall call, Runnable work) {
        main.post(() -> {
            if (ttsReady) { work.run(); return; }
            ttsWaiting.add(work);
            if (tts != null) return;
            tts = new TextToSpeech(getContext(), status -> main.post(() -> {
                if (status != TextToSpeech.SUCCESS) {
                    tts = null;
                    ttsWaiting.clear();
                    call.reject("This phone has no text-to-speech engine.");
                    return;
                }
                ttsReady = true;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) { }
                    @Override public void onDone(String id) { finish(id, null); }
                    @Override public void onError(String id) { finish(id, "The system voice failed."); }
                    @Override public void onStop(String id, boolean interrupted) { finish(id, null); }
                });
                for (Runnable r : ttsWaiting) r.run();
                ttsWaiting.clear();
            }));
        });
    }

    private void finish(String id, String error) {
        PluginCall call = speaking.remove(id);
        if (call == null) return;
        if (error == null) call.resolve(); else call.reject(error);
    }

    @PluginMethod
    public void ttsSpeak(PluginCall call) {
        String text = call.getString("text", "");
        withTts(call, () -> {
            String name = call.getString("voice", ""), language = call.getString("language", "");
            if (!language.isEmpty()) tts.setLanguage(Locale.forLanguageTag(language));
            Set<Voice> voices = name.isEmpty() ? null : tts.getVoices();
            if (voices != null) for (Voice v : voices) if (v.getName().equals(name)) { tts.setVoice(v); break; }
            Double rate = call.getDouble("rate", 1.0);
            tts.setSpeechRate(rate == null ? 1f : rate.floatValue());
            String id = "s" + speechIds.incrementAndGet();
            speaking.put(id, call);
            String part = text.length() > TextToSpeech.getMaxSpeechInputLength() ? text.substring(0, TextToSpeech.getMaxSpeechInputLength()) : text;
            if (tts.speak(part, TextToSpeech.QUEUE_ADD, null, id) != TextToSpeech.SUCCESS) finish(id, "The system voice failed.");
        });
    }

    @PluginMethod
    public void ttsStop(PluginCall call) {
        main.post(() -> {
            if (tts != null) tts.stop();
            for (String id : speaking.keySet()) finish(id, null);
            call.resolve();
        });
    }

    @PluginMethod
    public void ttsVoices(PluginCall call) {
        withTts(call, () -> {
            JSArray out = new JSArray();
            Set<Voice> voices = tts.getVoices();
            if (voices != null) for (Voice v : voices) {
                JSObject o = new JSObject();
                o.put("name", v.getName());
                o.put("language", v.getLocale().toLanguageTag());
                out.put(o);
            }
            JSObject r = new JSObject();
            r.put("voices", out);
            call.resolve(r);
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) tts.shutdown();
        super.handleOnDestroy();
    }

    private boolean hasAllFiles() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) return Environment.isExternalStorageManager();
        return getPermissionState("storage") == PermissionState.GRANTED;
    }

    private boolean termuxInstalled() {
        try { getContext().getPackageManager().getPackageInfo(TERMUX, 0); return true; }
        catch (PackageManager.NameNotFoundException e) { return false; }
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (hasAllFiles()) { call.resolve(new JSObject().put("granted", true)); return; }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception e) {
                Intent i = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            }
            // The user comes back to the app on their own; JS re-checks with info().
            call.resolve(new JSObject().put("granted", false).put("openedSettings", true));
        } else {
            requestPermissionForAlias("storage", call, "permissionDone");
        }
    }

    @PluginMethod
    public void requestTermuxPermission(PluginCall call) {
        if (getPermissionState("termux") == PermissionState.GRANTED) { call.resolve(new JSObject().put("granted", true)); return; }
        requestPermissionForAlias("termux", call, "permissionDone");
    }

    @PermissionCallback
    private void permissionDone(PluginCall call) {
        call.resolve(new JSObject().put("granted", hasAllFiles()).put("termux", getPermissionState("termux") == PermissionState.GRANTED));
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        String pkg = call.getString("package", getContext().getPackageName());
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void openTermux(PluginCall call) {
        Intent i = getContext().getPackageManager().getLaunchIntentForPackage(TERMUX);
        if (i == null) { call.reject("Termux is not installed"); return; }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    // ---------- files (absolute paths) ----------

    private File file(PluginCall call) throws Exception {
        String p = call.getString("path");
        if (p == null || p.isEmpty()) throw new Exception("path is required");
        if (p.startsWith("file://")) p = Uri.parse(p).getPath();
        if (p.startsWith("~/")) p = Environment.getExternalStorageDirectory().getAbsolutePath() + p.substring(1);
        if (!p.startsWith("/")) p = Environment.getExternalStorageDirectory().getAbsolutePath() + "/" + p;
        return new File(p);
    }

    private interface Job { void run() throws Exception; }

    private void bg(PluginCall call, Job job) {
        pool.execute(() -> {
            try { job.run(); }
            catch (Throwable e) { call.reject(e.getClass().getSimpleName() + ": " + e.getMessage()); }
        });
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            if (!f.isFile()) throw new Exception("not a file: " + f);
            long max = call.getLong("maxBytes", 20L * 1024 * 1024);
            if (f.length() > max) throw new Exception("file is " + f.length() + " bytes, over maxBytes " + max);
            byte[] data;
            try (InputStream in = new FileInputStream(f)) { data = readAll(in); }
            boolean b64 = "base64".equals(call.getString("encoding", "utf8"));
            call.resolve(new JSObject()
                .put("data", b64 ? Base64.encodeToString(data, Base64.NO_WRAP) : new String(data, StandardCharsets.UTF_8))
                .put("size", data.length));
        });
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            String data = call.getString("data", "");
            boolean b64 = "base64".equals(call.getString("encoding", "utf8"));
            boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
            File parent = f.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) throw new Exception("cannot create folder " + parent);
            byte[] bytes = b64 ? Base64.decode(data, Base64.DEFAULT) : data.getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = new FileOutputStream(f, append)) { out.write(bytes); }
            call.resolve(new JSObject().put("size", f.length()));
        });
    }

    private static JSObject statOf(File f) {
        return new JSObject()
            .put("name", f.getName())
            .put("path", f.getAbsolutePath())
            .put("dir", f.isDirectory())
            .put("size", f.isFile() ? f.length() : 0)
            .put("mtime", f.lastModified());
    }

    @PluginMethod
    public void stat(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            JSObject r = statOf(f).put("exists", f.exists());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void list(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            File[] kids = f.listFiles();
            if (kids == null) throw new Exception(f.exists() ? "cannot read folder " + f + " (permission?)" : "no such folder " + f);
            Arrays.sort(kids, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
            JSArray arr = new JSArray();
            for (File k : kids) arr.put(statOf(k));
            call.resolve(new JSObject().put("files", arr));
        });
    }

    @PluginMethod
    public void mkdir(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            if (!f.isDirectory() && !f.mkdirs()) throw new Exception("cannot create " + f);
            call.resolve();
        });
    }

    private static void deleteRec(File f) throws Exception {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRec(k);
        }
        if (f.exists() && !f.delete()) throw new Exception("cannot delete " + f);
    }

    @PluginMethod
    public void delete(PluginCall call) {
        bg(call, () -> {
            File f = file(call);
            if (!f.exists()) { call.resolve(new JSObject().put("deleted", false)); return; }
            if (f.isDirectory() && !Boolean.TRUE.equals(call.getBoolean("recursive", false))) {
                String[] kids = f.list();
                if (kids != null && kids.length > 0) throw new Exception("folder is not empty; pass recursive");
            }
            deleteRec(f);
            call.resolve(new JSObject().put("deleted", true));
        });
    }

    @PluginMethod
    public void move(PluginCall call) {
        bg(call, () -> {
            File from = file(call);
            String to = call.getString("to");
            if (to == null) throw new Exception("to is required");
            File dest = new File(to);
            if (dest.getParentFile() != null) dest.getParentFile().mkdirs();
            if (!from.renameTo(dest)) throw new Exception("cannot move " + from + " to " + dest);
            call.resolve();
        });
    }

    private static int copyTree(File from, File to, Set<String> skip) throws Exception {
        if (from.isDirectory()) {
            if (!to.isDirectory() && !to.mkdirs()) throw new Exception("cannot create " + to);
            int n = 0;
            File[] kids = from.listFiles();
            if (kids != null) for (File k : kids) {
                if (skip.contains(k.getName())) continue;
                n += copyTree(k, new File(to, k.getName()), skip);
            }
            return n;
        }
        if (to.isFile() && to.length() == from.length() && to.lastModified() >= from.lastModified()) return 0;
        try (InputStream in = new FileInputStream(from); OutputStream out = new FileOutputStream(to)) {
            byte[] buf = new byte[65536];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
        }
        to.setLastModified(from.lastModified());
        return 1;
    }

    /** Copies a folder tree (only changed files). Used to mirror the workspace to shared storage for git. */
    @PluginMethod
    public void copyTree(PluginCall call) {
        bg(call, () -> {
            File from = file(call);
            String to = call.getString("to");
            if (to == null) throw new Exception("to is required");
            Set<String> skip = new HashSet<>();
            JSArray ex = call.getArray("exclude");
            if (ex != null) for (int i = 0; i < ex.length(); i++) skip.add(ex.getString(i));
            int n = copyTree(from, new File(to), skip);
            call.resolve(new JSObject().put("copied", n));
        });
    }

    /** Saves a file into Download/RPHarness. Needs no permission on Android 10+. */
    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        bg(call, () -> {
            String name = call.getString("name");
            String data = call.getString("data", "");
            String mime = call.getString("mime", "application/octet-stream");
            if (name == null || name.isEmpty()) throw new Exception("name is required");
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver cr = getContext().getContentResolver();
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/RPHarness");
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new Exception("could not create the file in Downloads");
                try (OutputStream out = cr.openOutputStream(uri)) {
                    if (out == null) throw new Exception("could not open the file in Downloads");
                    out.write(bytes);
                }
                v.clear();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                cr.update(uri, v, null, null);
                call.resolve(new JSObject().put("path", "Download/RPHarness/" + name).put("uri", uri.toString()));
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "RPHarness");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("cannot create " + dir + " (storage permission?)");
                File f = new File(dir, name);
                try (OutputStream out = new FileOutputStream(f)) { out.write(bytes); }
                call.resolve(new JSObject().put("path", f.getAbsolutePath()));
            }
        });
    }

    // ---------- Android shell ----------

    @PluginMethod
    public void exec(PluginCall call) {
        bg(call, () -> {
            String cmd = call.getString("command");
            if (cmd == null) throw new Exception("command is required");
            ProcessBuilder pb = new ProcessBuilder("/system/bin/sh", "-c", cmd);
            String cwd = call.getString("cwd");
            pb.directory(new File(cwd != null ? cwd : getContext().getFilesDir().getAbsolutePath()));
            JSObject env = call.getObject("env");
            if (env != null) {
                Map<String, String> e = pb.environment();
                for (java.util.Iterator<String> it = env.keys(); it.hasNext(); ) { String k = it.next(); e.put(k, env.getString(k)); }
            }
            Process p = pb.start();
            String stdin = call.getString("stdin");
            try (OutputStream o = p.getOutputStream()) { if (stdin != null) o.write(stdin.getBytes(StandardCharsets.UTF_8)); }
            final byte[][] outs = new byte[2][];
            Thread t1 = new Thread(() -> { try { outs[0] = readAll(p.getInputStream()); } catch (Exception ignored) { outs[0] = new byte[0]; } });
            Thread t2 = new Thread(() -> { try { outs[1] = readAll(p.getErrorStream()); } catch (Exception ignored) { outs[1] = new byte[0]; } });
            t1.start(); t2.start();
            long timeout = call.getLong("timeoutMs", 60000L);
            boolean done = p.waitFor(timeout, TimeUnit.MILLISECONDS);
            if (!done) p.destroyForcibly();
            t1.join(2000); t2.join(2000);
            call.resolve(new JSObject()
                .put("stdout", outs[0] == null ? "" : new String(outs[0], StandardCharsets.UTF_8))
                .put("stderr", outs[1] == null ? "" : new String(outs[1], StandardCharsets.UTF_8))
                .put("exitCode", done ? p.exitValue() : -1)
                .put("timedOut", !done));
        });
    }

    // ---------- Termux (RUN_COMMAND intent) ----------

    @PluginMethod
    public void termux(PluginCall call) {
        if (!termuxInstalled()) { call.reject("Termux is not installed (install it from F-Droid or GitHub)"); return; }
        if (getPermissionState("termux") != PermissionState.GRANTED) { call.reject("RP Harness does not have the 'Run commands in Termux environment' permission yet"); return; }
        String script = call.getString("command");
        if (script == null) { call.reject("command is required"); return; }
        boolean background = !Boolean.FALSE.equals(call.getBoolean("background", true));
        long timeout = call.getLong("timeoutMs", 120000L);
        int id = NEXT_ID.incrementAndGet();
        String action = getContext().getPackageName() + ".TERMUX_RESULT." + id;
        Context ctx = getContext();
        final boolean[] finished = { false };

        BroadcastReceiver rcv = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent intent) {
                synchronized (finished) { if (finished[0]) return; finished[0] = true; }
                try { ctx.unregisterReceiver(this); } catch (Exception ignored) {}
                Bundle b = intent.getBundleExtra("result");
                if (b == null) { call.reject("Termux returned no result"); return; }
                JSObject r = new JSObject()
                    .put("stdout", b.getString("stdout", ""))
                    .put("stderr", b.getString("stderr", ""))
                    .put("exitCode", b.getInt("exitCode", -1))
                    .put("err", b.getInt("err", -1))
                    .put("errmsg", b.getString("errmsg", ""));
                call.resolve(r);
            }
        };
        ContextCompat.registerReceiver(ctx, rcv, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);

        Intent result = new Intent(action).setPackage(ctx.getPackageName());
        int flags = PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent pi = PendingIntent.getBroadcast(ctx, id, result, flags);

        Intent i = new Intent();
        i.setClassName(TERMUX, "com.termux.app.RunCommandService");
        i.setAction("com.termux.RUN_COMMAND");
        i.putExtra("com.termux.RUN_COMMAND_PATH", TERMUX_PREFIX + "/bin/bash");
        i.putExtra("com.termux.RUN_COMMAND_STDIN", script);
        i.putExtra("com.termux.RUN_COMMAND_WORKDIR", call.getString("cwd", TERMUX_HOME));
        i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", background);
        i.putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0");
        i.putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL", call.getString("label", "RP Harness command"));
        i.putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", pi);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i); else ctx.startService(i);
        } catch (Exception e) {
            synchronized (finished) { finished[0] = true; }
            try { ctx.unregisterReceiver(rcv); } catch (Exception ignored) {}
            call.reject("Could not start Termux: " + e.getMessage());
            return;
        }
        main.postDelayed(() -> {
            synchronized (finished) { if (finished[0]) return; finished[0] = true; }
            try { ctx.unregisterReceiver(rcv); } catch (Exception ignored) {}
            call.reject("No answer from Termux after " + (timeout / 1000) + " s. Check that allow-external-apps = true is set in ~/.termux/termux.properties, and that Termux is not blocked by battery optimisation.");
        }, timeout);
    }
}
