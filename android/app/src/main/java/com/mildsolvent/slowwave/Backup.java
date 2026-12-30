package com.mildsolvent.slowwave;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Copies of the journal and settings outside the app, in Documents/Slowwave on the phone, so they
 * survive a broken update or an uninstall. One file per day (the last 14 are kept), plus one
 * before every update and restore. Written through MediaStore (Android 10+), which needs no permission.
 * The file is the JSON the web UI builds; restoring reads a file the user picks (after a
 * reinstall Android hides the old files from the app, but never from the system file picker).
 */
final class Backup {
    static final String DIR = Environment.DIRECTORY_DOCUMENTS + "/Slowwave";
    static final int PICK_REQUEST = 21;
    private static final int KEEP = 14, MAX_BYTES = 64 * 1024 * 1024;
    private static final String FILE = "file:";      // meta key prefix: file name -> its MediaStore uri

    private Backup() { }

    static SharedPreferences meta(Context ctx) { return ctx.getSharedPreferences("slowwave_backup", Context.MODE_PRIVATE); }

    static boolean available() { return Build.VERSION.SDK_INT >= 29; }

    /**
     * Writes one copy and reads it back. tag: "" for the daily file, or "before-update" / "before-restore".
     * entries: journal length; if it suddenly shrank (storage lost), the good copies are left alone and
     * a separate "-new" file is used. Returns null when saved, else what went wrong.
     */
    static synchronized String write(Context ctx, String json, int entries, String tag) {
        if (!available()) return "needs Android 10 or newer";
        SharedPreferences m = meta(ctx);
        String error;
        try {
            boolean shrank = entries < m.getInt("entries", 0);
            String kind = (tag.isEmpty() ? "" : "-" + tag) + (shrank ? "-new" : "");
            String name = "slowwave-" + new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()) + kind + ".json";
            byte[] data = json.getBytes(StandardCharsets.UTF_8);
            ContentResolver cr = ctx.getContentResolver();
            // the uri is remembered: a file left by an earlier install can hold the same name
            String known = m.getString(FILE + name, null);
            boolean ok = false;
            if (known != null) try { ok = put(cr, Uri.parse(known), data); } catch (Exception gone) { /* deleted by the user: make a new one */ }
            if (!ok) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, DIR + "/");
                Uri uri = cr.insert(MediaStore.Files.getContentUri("external"), v);
                if (uri == null || !put(cr, uri, data)) throw new Exception("the file could not be written");
                m.edit().putString(FILE + name, uri.toString()).commit();
            }
            SharedPreferences.Editor e = m.edit().putLong("savedAt", System.currentTimeMillis()).remove("error");
            if (!shrank) e.putInt("entries", entries);
            e.commit();
            prune(ctx, kind);
            return null;
        } catch (Exception e) { error = e.getMessage() == null ? e.toString() : e.getMessage(); }
        m.edit().putString("error", error).commit();
        return error;
    }

    private static boolean put(ContentResolver cr, Uri uri, byte[] data) throws Exception {
        try (OutputStream os = cr.openOutputStream(uri, "wt")) { if (os == null) return false; os.write(data); }
        return Arrays.equals(data, read(cr, uri));
    }

    private static byte[] read(ContentResolver cr, Uri uri) throws Exception {
        try (InputStream in = cr.openInputStream(uri)) {
            if (in == null) throw new Exception("the file could not be opened");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) {
                out.write(buf, 0, n);
                if (out.size() > MAX_BYTES) throw new Exception("the file is too big");
            }
            return out.toByteArray();
        }
    }

    static String readText(Context ctx, Uri uri) throws Exception { return new String(read(ctx.getContentResolver(), uri), StandardCharsets.UTF_8); }

    /** Keeps the newest files of this kind (the names sort by date). */
    private static void prune(Context ctx, String kind) {
        List<String> names = new ArrayList<>();
        for (String k : meta(ctx).getAll().keySet())
            if (k.startsWith(FILE) && k.matches("file:slowwave-\\d{4}-\\d\\d-\\d\\d" + kind + "\\.json")) names.add(k);
        Collections.sort(names);
        for (int i = 0; i < names.size() - KEEP; i++) {
            try { ctx.getContentResolver().delete(Uri.parse(meta(ctx).getString(names.get(i), "")), null, null); } catch (Exception ignored) { }
            meta(ctx).edit().remove(names.get(i)).apply();
        }
    }

    /** The system file picker, opening in Documents/Slowwave where possible. */
    static Intent pickIntent() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:" + DIR));
    }
}
