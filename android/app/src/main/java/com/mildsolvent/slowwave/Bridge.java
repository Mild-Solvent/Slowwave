package com.mildsolvent.slowwave;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** window.SlowwaveNative: the web UI's handle on the native night engine. */
final class Bridge {
    private final MainActivity act;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private final ExecutorService backupIo = Executors.newSingleThreadExecutor();

    Bridge(MainActivity act) {
        this.act = act;
        InstallReceiver.listener = (state, message) -> updateEvent(state, 0, 0, message);
    }

    // ---- in-app updates (see Updater): results arrive at window.__swUpdate(json) ----
    private void js(String code) {
        act.runOnUiThread(() -> { if (act.web != null) act.web.evaluateJavascript(code, null); });
    }

    private void updateEvent(String state, long done, long total, String message) {
        try {
            JSONObject o = new JSONObject().put("state", state).put("done", done).put("total", total);
            if (message != null) o.put("message", message);
            js("window.__swUpdate && window.__swUpdate(" + o + ")");
        } catch (Exception ignored) { }
    }

    /** Asks the devbox app store for a newer Slowwave (feedUrl empty = the real store). */
    @JavascriptInterface
    public void updateCheck(String feedUrl) {
        io.execute(() -> {
            JSONObject r = Updater.check(act, feedUrl);
            try { r.put("state", "checked"); } catch (Exception ignored) { }
            js("window.__swUpdate && window.__swUpdate(" + r + ")");
        });
    }

    @JavascriptInterface
    public void updateDownload(String url, String sha256) {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) { updateEvent("failed", 0, 0, "bad update link"); return; }
        io.execute(() -> Updater.download(act, url, sha256, this::updateEvent));
    }

    @JavascriptInterface
    public void updateInstall() {
        act.runOnUiThread(() -> {
            if (!Updater.canInstall(act)) {
                updateEvent("needs-permission", 0, 0, null);
                try { Updater.openInstallPermission(act); } catch (Exception e) { updateEvent("failed", 0, 0, e.getMessage()); }
                return;
            }
            try { Updater.install(act); updateEvent("installing", 0, 0, null); }
            catch (Exception e) { Updater.cleanup(act); updateEvent("failed", 0, 0, e.getMessage()); }
        });
    }

    @JavascriptInterface
    public String updateReadyVersion() { return Updater.readyVersion(act); }

    @JavascriptInterface
    public boolean updateCanInstall() { return Updater.canInstall(act); }

    /** Height of the status bar / navigation bar over the page, in CSS px (0 when the page isn't under them). */
    @JavascriptInterface
    public float insetTop() { return act.insetTop; }

    @JavascriptInterface
    public float insetBottom() { return act.insetBottom; }

    // ---- backup copies in Documents/Slowwave (see Backup) ----
    private String picked = "";

    /** Daily copy, written in the background. */
    @JavascriptInterface
    public void backupSave(String json, int entries) {
        backupIo.execute(() -> { Backup.write(act, json, entries, ""); js("window.__swBackup && window.__swBackup({state:'saved'})"); });
    }

    /** Writes a separate copy right now and waits for it. Returns "" when it is safely on the phone. */
    @JavascriptInterface
    public String backupNow(String json, int entries, String tag) {
        String error = Backup.write(act, json, entries, "before-restore".equals(tag) ? tag : "before-update");
        return error == null ? "" : error;
    }

    @JavascriptInterface
    public String backupInfo() {
        try {
            return new JSONObject().put("available", Backup.available()).put("where", Backup.DIR)
                    .put("savedAt", Backup.meta(act).getLong("savedAt", 0)).put("error", Backup.meta(act).getString("error", "")).toString();
        } catch (Exception e) { return "{}"; }
    }

    /** Opens the file picker; the file's text is then waiting in backupTakePicked(). */
    @JavascriptInterface
    public void backupPick() {
        act.runOnUiThread(() -> {
            try { act.startActivityForResult(Backup.pickIntent(), Backup.PICK_REQUEST); }
            catch (Exception e) { js("window.__swBackup && window.__swBackup({state:'failed'})"); }
        });
    }

    void backupPicked(Uri uri) {
        backupIo.execute(() -> {
            try {
                String text = Backup.readText(act, uri);
                synchronized (this) { picked = text; }
                js("window.__swBackup && window.__swBackup({state:'picked'})");
            } catch (Exception e) { js("window.__swBackup && window.__swBackup({state:'failed'})"); }
        });
    }

    @JavascriptInterface
    public synchronized String backupTakePicked() { String t = picked; picked = ""; return t; }

    /** Loads the page again from the app's side (a script's own reload can get stuck after the file picker). */
    @JavascriptInterface
    public void reloadPage() { act.runOnUiThread(() -> { if (act.web != null) act.web.reload(); }); }

    /** Puts a night from a backup back as "last night", so its morning card shows again. */
    @JavascriptInterface
    public boolean backupRestoreLast(String json) {
        try { new JSONObject(json).getLong("start"); } catch (Exception e) { return false; }
        return SleepService.prefs(act).edit().putString("last", json).commit();
    }

    @JavascriptInterface
    public String start(String cfgJson) {
        try {
            JSONObject plan = SleepService.prepare(act, new JSONObject(cfgJson));
            Intent i = new Intent(act, SleepService.class);
            act.startForegroundService(i);
            askNotificationsOnce();
            return new JSONObject().put("ok", true).put("plan", plan).toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
        }
    }

    @JavascriptInterface
    public void stop() { SleepService.stopNight(act); }

    @JavascriptInterface
    public String status() {
        try { return SleepService.status(act).toString(); }
        catch (Exception e) { return "{\"state\":\"idle\"}"; }
    }

    @JavascriptInterface
    public String test(String cfgJson) {
        try {
            JSONObject c = new JSONObject(cfgJson);
            SleepService.playTest(c);
            Engine.Pattern p = Engine.pattern(c.optString("pattern", "rhythm"));
            return new JSONObject().put("ok", true).put("bursts", p.bursts).put("intervalMs", p.intervalMs).toString();
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    /** Plays one lucid cue now (cue test and the pre-sleep training). */
    @JavascriptInterface
    public void playCue(int vol) { SleepService.playCue(vol); }

    /** "A cue woke me": no cues for 45 min. */
    @JavascriptInterface
    public void cueWokeMe() { SleepService.cueWokeMe(); }

    /** "I'm up for the day" during the lucid break: tell Dreamin Time the break is over. */
    @JavascriptInterface
    public void endLucidBreak() { SleepService.tellDreamin(act, 0); }

    /** Lowest screen brightness for the red break and the cue training (back to normal when off). */
    @JavascriptInterface
    public void dim(boolean on) {
        act.runOnUiThread(() -> {
            WindowManager.LayoutParams lp = act.getWindow().getAttributes();
            lp.screenBrightness = on ? 0.02f : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
            act.getWindow().setAttributes(lp);
        });
    }

    @JavascriptInterface
    public String peekLastSession() { return SleepService.prefs(act).getString("last", ""); }

    @JavascriptInterface
    public String takeLastSession() {
        String s = SleepService.prefs(act).getString("last", "");
        SleepService.prefs(act).edit().remove("last").apply();
        return s;
    }

    @JavascriptInterface
    public void keepScreenOn(boolean on) {
        act.runOnUiThread(() -> {
            if (on) act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    @JavascriptInterface
    public String version() { return BuildConfig.VERSION_NAME; }

    private void askNotificationsOnce() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (act.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        if (SleepService.prefs(act).getBoolean("askedNotif", false)) return;
        SleepService.prefs(act).edit().putBoolean("askedNotif", true).apply();
        act.runOnUiThread(() -> act.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1));
    }
}
