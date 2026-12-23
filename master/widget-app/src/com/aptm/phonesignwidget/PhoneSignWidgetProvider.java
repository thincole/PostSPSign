package com.aptm.phonesignwidget;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class PhoneSignWidgetProvider extends AppWidgetProvider {
    public static final String ACTION_REFRESH = "com.aptm.phonesignwidget.ACTION_REFRESH";
    public static final String ACTION_TICK = "com.aptm.phonesignwidget.ACTION_TICK";

    private static final long INTERVAL_ACTIVE_MS = 45_000L;   // 45s when screen is ON
    private static final long INTERVAL_IDLE_MS = 180_000L;    // 3m when screen is OFF
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    @Override
    public void onEnabled(Context context) {
        super.onEnabled(context);
        scheduleNext(context, INTERVAL_ACTIVE_MS);
    }

    @Override
    public void onDisabled(Context context) {
        super.onDisabled(context);
        if (!hasAnyWidgets(context)) cancelSchedule(context);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        JSONObject cached = DataRepository.loadSnapshot(context);
        if (cached != null) {
            renderAll(context, appWidgetManager, appWidgetIds, cached, false);
        }
        refreshAllWidgetsAsync(context, goAsync());
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();

        if (ACTION_REFRESH.equals(action)) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(context);
            JSONObject cached = DataRepository.loadSnapshot(context);
            if (cached != null) {
                int[] ids = mgr.getAppWidgetIds(new ComponentName(context, PhoneSignWidgetProvider.class));
                if (ids != null && ids.length > 0) renderAll(context, mgr, ids, cached, true);
                int[] pcIds = mgr.getAppWidgetIds(new ComponentName(context, MachineSpeedWidgetProvider.class));
                if (pcIds != null && pcIds.length > 0) MachineSpeedWidgetProvider.renderAll(context, mgr, pcIds, cached, true);
            }
            refreshAllWidgetsAsync(context, goAsync());
        } else if (ACTION_TICK.equals(action)) {
            if (!hasAnyWidgets(context)) {
                cancelSchedule(context);
                return;
            }
            if (!isScreenOn(context)) {
                scheduleNext(context, INTERVAL_IDLE_MS);
                return;
            }
            refreshAllWidgetsAsync(context, goAsync());
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            if (hasAnyWidgets(context)) {
                scheduleNext(context, 15_000L);
            }
        }
    }

    public static void refreshAllWidgetsAsync(final Context context, final PendingResult pr) {
        final Context appCtx = context.getApplicationContext();
        WORKER.execute(new Runnable() {
            @Override public void run() {
                try {
                    JSONObject snap = DataRepository.fetchAndSave(appCtx);
                    AppWidgetManager mgr = AppWidgetManager.getInstance(appCtx);

                    int[] ids = mgr.getAppWidgetIds(new ComponentName(appCtx, PhoneSignWidgetProvider.class));
                    if (ids != null && ids.length > 0) {
                        renderAll(appCtx, mgr, ids, snap, false);
                        mgr.notifyAppWidgetViewDataChanged(ids, R.id.phone_list);
                    }

                    int[] pcIds = mgr.getAppWidgetIds(new ComponentName(appCtx, MachineSpeedWidgetProvider.class));
                    if (pcIds != null && pcIds.length > 0) {
                        MachineSpeedWidgetProvider.renderAll(appCtx, mgr, pcIds, snap, false);
                    }

                    if ((ids != null && ids.length > 0) || (pcIds != null && pcIds.length > 0)) {
                        scheduleNext(appCtx, isScreenOn(appCtx) ? INTERVAL_ACTIVE_MS : INTERVAL_IDLE_MS);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (pr != null) pr.finish();
                }
            }
        });
    }

    public static boolean hasAnyWidgets(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] a = mgr.getAppWidgetIds(new ComponentName(ctx, PhoneSignWidgetProvider.class));
        int[] b = mgr.getAppWidgetIds(new ComponentName(ctx, MachineSpeedWidgetProvider.class));
        return (a != null && a.length > 0) || (b != null && b.length > 0);
    }

    public static void renderAll(Context ctx, AppWidgetManager mgr, int[] ids, JSONObject snap, boolean loading) {
        if (ids == null) return;
        for (int appWidgetId : ids) {
            RemoteViews rv = buildViews(ctx, appWidgetId, snap, loading);
            mgr.updateAppWidget(appWidgetId, rv);
        }
    }

    public static void bindPill(RemoteViews rv, int containerId, int rateId, int cntId, double rate, long today) {
        boolean active = rate >= 0.1;
        rv.setInt(containerId, "setBackgroundResource", active ? R.drawable.bg_pill_active : R.drawable.bg_pill_idle);
        rv.setTextViewText(rateId, String.format(Locale.US, "%.1f vid/p", rate));
        rv.setTextColor(rateId, active ? Color.parseColor("#34D399") : Color.parseColor("#F87171"));
        rv.setTextViewText(cntId, String.format(Locale.US, "%,d", today));
        rv.setTextColor(cntId, active ? Color.parseColor("#A7F3D0") : Color.parseColor("#34D399"));
    }

    private static RemoteViews buildViews(Context ctx, int appWidgetId, JSONObject snap, boolean loading) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_phonesign);

        boolean masterOk = snap != null && snap.optBoolean("masterOk", false);
        boolean dbOk = snap != null && snap.optBoolean("dbOk", false);
        int ready = snap != null ? snap.optInt("readyCount", 0) : 0;
        int selected = snap != null ? snap.optInt("selectedCount", 0) : 0;
        int stalls = snap != null ? snap.optInt("stallCount", 0) : 0;
        int busy = snap != null ? snap.optInt("busyCount", 0) : 0;
        int queue = snap != null ? snap.optInt("queueLen", 0) : 0;
        double rate = snap != null ? snap.optDouble("ratePerMin", 0.0) : 0.0;
        long totalProducts = snap != null ? snap.optLong("totalProducts", -1) : -1;
        int mBat = snap != null ? snap.optInt("masterBat", -1) : -1;
        double mTemp = snap != null ? snap.optDouble("masterTemp", -1.0) : -1.0;
        String updatedAt = snap != null ? snap.optString("updatedAt", "--:--:--") : "--:--:--";
        String errMsg = snap != null ? snap.optString("errorMsg", "") : "";

        // Header dot & count color
        if (!masterOk) {
            rv.setImageViewResource(R.id.hdr_dot, R.drawable.dot_red);
            rv.setTextViewText(R.id.hdr_count, "OFFLINE");
            rv.setTextColor(R.id.hdr_count, Color.parseColor("#EF4444"));
        } else if (stalls == 0) {
            rv.setImageViewResource(R.id.hdr_dot, R.drawable.dot_green);
            rv.setTextViewText(R.id.hdr_count, ready + "/" + selected);
            rv.setTextColor(R.id.hdr_count, Color.parseColor("#10B981"));
        } else if (stalls <= 2) {
            rv.setImageViewResource(R.id.hdr_dot, R.drawable.dot_amber);
            rv.setTextViewText(R.id.hdr_count, ready + "/" + selected);
            rv.setTextColor(R.id.hdr_count, Color.parseColor("#F59E0B"));
        } else {
            rv.setImageViewResource(R.id.hdr_dot, R.drawable.dot_red);
            rv.setTextViewText(R.id.hdr_count, ready + "/" + selected);
            rv.setTextColor(R.id.hdr_count, Color.parseColor("#EF4444"));
        }

        // Metrics
        String metricsStr = String.format(Locale.US, "%.0f/p · B:%d · Q:%d", rate, busy, queue);
        rv.setTextViewText(R.id.hdr_metrics, metricsStr);

        if (stalls > 0) {
            rv.setViewVisibility(R.id.hdr_alert, View.VISIBLE);
            rv.setTextViewText(R.id.hdr_alert, "⚠ " + stalls + " treo");
        } else {
            rv.setViewVisibility(R.id.hdr_alert, View.GONE);
        }

        rv.setTextViewText(R.id.btn_refresh, loading ? "…" : "↻");

        // Sub-status strip: Master bat/temp, DB status, timestamp
        if (!masterOk && !errMsg.isEmpty()) {
            rv.setTextViewText(R.id.hdr_sub, "⚠ " + errMsg + " · " + updatedAt);
            rv.setTextColor(R.id.hdr_sub, Color.parseColor("#FCA5A5"));
        } else {
            String mStr = (mBat >= 0 ? (mBat + "%") : "--") + (mTemp >= 0 ? String.format(Locale.US, " %.0f°C", mTemp) : "");
            String dbStr;
            if (!dbOk) {
                dbStr = "DB LỖI";
            } else if (totalProducts >= 1_000_000) {
                dbStr = String.format(Locale.US, "DB %.2fM", totalProducts / 1_000_000.0);
            } else {
                dbStr = "DB OK";
            }
            rv.setTextViewText(R.id.hdr_sub, "Master " + mStr + "  ·  " + dbStr + "  ·  " + updatedAt);
            rv.setTextColor(R.id.hdr_sub, dbOk ? Color.parseColor("#94A3B8") : Color.parseColor("#F87171"));
        }

        // Bind CT2A & APTM vid/p pills
        double ct2aRate = snap != null ? snap.optDouble("ct2aRate", 0.0) : 0.0;
        long ct2aToday = snap != null ? snap.optLong("ct2aToday", 0) : 0;
        double aptmRate = snap != null ? snap.optDouble("aptmRate", 0.0) : 0.0;
        long aptmToday = snap != null ? snap.optLong("aptmToday", 0) : 0;
        bindPill(rv, R.id.pill_ct2a, R.id.p1_rate, R.id.p1_cnt, ct2aRate, ct2aToday);
        bindPill(rv, R.id.pill_aptm, R.id.p2_rate, R.id.p2_cnt, aptmRate, aptmToday);

        String others = snap != null ? snap.optString("othersSummary", "") : "";
        if (!others.isEmpty()) {
            rv.setViewVisibility(R.id.pc_others_line, View.VISIBLE);
            rv.setTextViewText(R.id.pc_others_line, others);
        } else {
            rv.setViewVisibility(R.id.pc_others_line, View.GONE);
        }

        // Bind scrollable ListView
        Intent svcIntent = new Intent(ctx, PhoneListService.class);
        svcIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId);
        svcIntent.setData(Uri.parse(svcIntent.toUri(Intent.URI_INTENT_SCHEME)));
        rv.setRemoteAdapter(R.id.phone_list, svcIntent);
        rv.setEmptyView(R.id.phone_list, R.id.empty_view);

        // Tap refresh button -> immediate refresh
        Intent refreshIntent = new Intent(ctx, PhoneSignWidgetProvider.class);
        refreshIntent.setAction(ACTION_REFRESH);
        PendingIntent refreshPi = PendingIntent.getBroadcast(
                ctx, 1001, refreshIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.btn_refresh, refreshPi);

        // Tap header -> open full Manage WebView activity
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
                ctx, 1002, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.hdr_title, openPi);
        rv.setOnClickPendingIntent(R.id.hdr_count, openPi);
        rv.setOnClickPendingIntent(R.id.hdr_metrics, openPi);
        rv.setOnClickPendingIntent(R.id.hdr_sub, openPi);
        rv.setOnClickPendingIntent(R.id.pill_ct2a, openPi);
        rv.setOnClickPendingIntent(R.id.pill_aptm, openPi);

        // Tap any phone row -> open Manage WebView activity
        Intent rowTemplate = new Intent(ctx, MainActivity.class);
        rowTemplate.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent rowPi = PendingIntent.getActivity(
                ctx, 1003, rowTemplate, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
        rv.setPendingIntentTemplate(R.id.phone_list, rowPi);

        return rv;
    }

    public static void scheduleNext(Context ctx, long delayMs) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = getTickIntent(ctx);
            long triggerAt = SystemClock.elapsedRealtime() + delayMs;
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME, triggerAt, pi);
        } catch (Exception ignored) {}
    }

    public static void cancelSchedule(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(getTickIntent(ctx));
        } catch (Exception ignored) {}
    }

    private static PendingIntent getTickIntent(Context ctx) {
        Intent i = new Intent(ctx, PhoneSignWidgetProvider.class);
        i.setAction(ACTION_TICK);
        return PendingIntent.getBroadcast(ctx, 2001, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean isScreenOn(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Exception e) {
            return true;
        }
    }
}
