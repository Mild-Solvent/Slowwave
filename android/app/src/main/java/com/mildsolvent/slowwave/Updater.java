package com.mildsolvent.slowwave;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * In-app updates from father's devbox app store (ported from Questboard's updater, which is proven on
 * his phone). check() reads the store feed (GET /apps/api/apps, a {total, projects:[...]} object), finds
 * the project whose meta.package is this app, and reports a newer meta.versionCode. download() saves the
 * -android.apk into the app's private cache (never Downloads), checks its sha256 from the feed, its
 * package and that it is newer. install() hands it to PackageInstaller: Android shows one "Update"
 * confirm and only accepts an APK signed with the same key. The file is deleted once the new version
 * starts, so nothing is left behind.
 */
final class Updater {
    static final String FEED = "https://devbox.tail20cc8f.ts.net/apps/api/apps";

    interface Progress { void on(String state, long done, long total, String message); }

    private Updater() { }

    static File dir(Context ctx) {
        File d = new File(ctx.getCacheDir(), "update");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static File apk(Context ctx) { return new File(dir(ctx), "next.apk"); }

    static void cleanup(Context ctx) {
        File[] fs = dir(ctx).listFiles();
        if (fs != null) for (File f : fs) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    /** On start: keeps a finished download only if it is still newer than this app. */
    static void cleanupStale(Context ctx) {
        File[] fs = dir(ctx).listFiles();
        if (fs == null) return;
        for (File f : fs) if (!f.getName().equals("next.apk")) //noinspection ResultOfMethodCallIgnored
            f.delete();
        if (readyVersion(ctx) == null) cleanup(ctx);
    }

    static long currentVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    /** versionName of the downloaded update when it is a newer Slowwave, else null. */
    static String readyVersion(Context ctx) {
        File f = apk(ctx);
        if (!f.exists()) return null;
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(f.getAbsolutePath(), 0);
            if (pi == null || !ctx.getPackageName().equals(pi.packageName)) return null;
            long vc = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            return vc > currentVersionCode(ctx) ? pi.versionName : null;
        } catch (Exception e) { return null; }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setUseCaches(false);
        c.setRequestProperty("User-Agent", "Slowwave-Android/" + BuildConfig.VERSION_NAME);
        return c;
    }

    /**
     * Asks the store for a newer version. Returns {ok, current, currentCode, available, version,
     * versionCode, whatsNew, url, sha256, size} or {ok:false, error}. Runs on a worker thread.
     */
    static JSONObject check(Context ctx, String feedUrl) {
        JSONObject r = new JSONObject();
        HttpURLConnection c = null;
        try {
            r.put("current", BuildConfig.VERSION_NAME).put("currentCode", currentVersionCode(ctx));
            String feed = feedUrl == null || feedUrl.isEmpty() ? FEED : feedUrl;
            c = open(feed);
            int code = c.getResponseCode();
            if (code / 100 != 2) throw new Exception("the app store answered HTTP " + code);
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            }
            JSONObject root = new JSONObject(bo.toString("UTF-8"));
            JSONArray projects = root.optJSONArray("projects");
            if (projects == null) projects = root.optJSONArray("apps");
            if (projects == null) throw new Exception("the app store feed has no project list");
            for (int i = 0; i < projects.length(); i++) {
                JSONObject p = projects.getJSONObject(i), meta = p.optJSONObject("meta");
                if (meta == null || !ctx.getPackageName().equals(meta.optString("package"))) continue;
                JSONArray files = p.optJSONArray("files");
                String file = null; long size = 0;
                if (files != null) for (int k = 0; k < files.length(); k++) {
                    JSONObject f = files.getJSONObject(k);
                    String path = f.optString("path");
                    if (path.endsWith("-android.apk")) { file = path; size = f.optLong("size"); break; }
                }
                long vc = meta.optLong("versionCode", 0);
                String base = feed.substring(0, feed.indexOf("/api/"));
                r.put("ok", true).put("version", meta.optString("version")).put("versionCode", vc)
                        .put("whatsNew", meta.optString("whatsNew"))
                        .put("available", file != null && vc > currentVersionCode(ctx));
                if (file != null) {
                    r.put("url", base + "/f/" + p.optString("name") + "/" + file).put("size", size);
                    JSONObject sums = meta.optJSONObject("sha256");
                    if (sums != null) r.put("sha256", sums.optString(file, ""));
                }
                return r;
            }
            throw new Exception("Slowwave is not in the app store");
        } catch (Exception e) {
            try { r.put("ok", false).put("error", e.getMessage() == null ? e.toString() : e.getMessage()); } catch (Exception ignored) { }
            return r;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Downloads url into the private cache and checks it. Runs on a worker thread. */
    static void download(Context ctx, String url, String sha256, Progress p) {
        File out = apk(ctx);
        File part = new File(dir(ctx), "next.apk.part");
        HttpURLConnection c = null;
        try {
            cleanup(ctx);
            c = open(url);
            int code = c.getResponseCode();
            if (code / 100 != 2) throw new Exception("download failed (HTTP " + code + ")");
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long total = c.getContentLengthLong(), done = 0, lastTick = 0;
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    md.update(buf, 0, n);
                    done += n;
                    long now = System.currentTimeMillis();
                    if (now - lastTick > 250) { lastTick = now; p.on("downloading", done, total, null); }
                }
            }
            if (sha256 != null && !sha256.isEmpty()) {
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (!hex.toString().equalsIgnoreCase(sha256)) throw new Exception("the download is damaged (checksum does not match)");
            }
            if (!part.renameTo(out)) throw new Exception("could not save the update");
            PackageInfo pi = ctx.getPackageManager().getPackageArchiveInfo(out.getAbsolutePath(), 0);
            if (pi == null) throw new Exception("the download is not an Android app");
            if (!ctx.getPackageName().equals(pi.packageName)) throw new Exception("the download is not Slowwave");
            long vc = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            if (vc <= currentVersionCode(ctx)) throw new Exception("the download is not newer than this version");
            p.on("ready", out.length(), out.length(), pi.versionName);
        } catch (Exception e) {
            cleanup(ctx);
            p.on("failed", 0, 0, e.getMessage() == null ? e.toString() : e.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static boolean canInstall(Context ctx) { return ctx.getPackageManager().canRequestPackageInstalls(); }

    /** Hands the downloaded APK to PackageInstaller; Android then asks once. */
    static void install(Context ctx) throws Exception {
        File f = apk(ctx);
        if (!f.exists()) throw new Exception("no update downloaded");
        PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(ctx.getPackageName());
        params.setSize(f.length());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = pi.createSession(params);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream os = s.openWrite("slowwave.apk", 0, f.length())) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                s.fsync(os);
            }
            Intent i = new Intent(ctx, InstallReceiver.class);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getBroadcast(ctx, id, i, flags);
            UpdatedReceiver.markStarted(ctx);
            s.commit(pending.getIntentSender());
        }
    }

    static void openInstallPermission(Context ctx) {
        Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, android.net.Uri.parse("package:" + ctx.getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
    }
}
