package com.mildsolvent.slowwave;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Bundle;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;

public class MainActivity extends Activity {
    WebView web;
    private Bridge bridge;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyAlarmFlags();
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#07080d"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        web.setWebChromeClient(new WebChromeClient());
        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "SlowwaveNative");
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        setContentView(root);
        keepAboveKeyboard(root);
        web.loadUrl("file:///android_asset/www/index.html");
        Updater.cleanupStale(this);                       // the update file goes once the new version runs
        try { getSystemService(android.app.NotificationManager.class).cancel(UpdatedReceiver.NOTIFY_ID); } catch (Exception ignored) { }
    }

    /** System bar heights in CSS px; the page uses them where the WebView reports no safe area itself. */
    volatile float insetTop, insetBottom;

    /**
     * Android 15+ draws the app edge to edge and no longer shrinks it for the keyboard (adjustResize), so pad
     * the page up by the keyboard height. Where the system still resizes, the keyboard inset is already used up.
     */
    private void keepAboveKeyboard(FrameLayout root) {
        if (Build.VERSION.SDK_INT < 30) return;
        if (BuildConfig.DEBUG && getIntent().getBooleanExtra("edge", false)) getWindow().setDecorFitsSystemWindows(false); // for emu-test
        root.setOnApplyWindowInsetsListener((v, in) -> {
            int ime = in.getInsets(WindowInsets.Type.ime()).bottom;
            v.setPadding(0, 0, 0, ime);
            Insets bars = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            float density = getResources().getDisplayMetrics().density;
            insetTop = bars.top / density;
            insetBottom = ime > 0 ? 0 : bars.bottom / density;
            web.evaluateJavascript("window.__swInsets && window.__swInsets(" + insetTop + "," + insetBottom + ")", null);
            if (ime == 0) return in;
            return new WindowInsets.Builder(in).setInsets(WindowInsets.Type.ime(), Insets.NONE)
                .setInsets(WindowInsets.Type.navigationBars(), Insets.NONE).build();
        });
    }

    /** While the alarm rings, show over the lock screen and turn the screen on (full-screen alarm notification). */
    @SuppressWarnings("deprecation")
    private void applyAlarmFlags() {
        boolean ringing = SleepService.isRinging();
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(ringing); setTurnScreenOn(ringing); }
        else {
            int f = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            if (ringing) getWindow().addFlags(f); else getWindow().clearFlags(f);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        applyAlarmFlags();
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyAlarmFlags();
        if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('sw-resume'))", null);
    }

    /** A backup file was picked to restore. */
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == Backup.PICK_REQUEST && resultCode == RESULT_OK && data != null && data.getData() != null) bridge.backupPicked(data.getData());
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack ? window.onBack() : false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
    }
}
