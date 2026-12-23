package com.aptm.phonesignwidget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

import org.json.JSONObject;

public class MachineSpeedWidgetProvider extends AppWidgetProvider {

    @Override
    public void onEnabled(Context context) {
        super.onEnabled(context);
        PhoneSignWidgetProvider.scheduleNext(context, 45_000L);
    }

    @Override
    public void onDisabled(Context context) {
        super.onDisabled(context);
        if (!PhoneSignWidgetProvider.hasAnyWidgets(context)) {
            PhoneSignWidgetProvider.cancelSchedule(context);
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        JSONObject cached = DataRepository.loadSnapshot(context);
        if (cached != null) {
            renderAll(context, appWidgetManager, appWidgetIds, cached, false);
        }
        PhoneSignWidgetProvider.refreshAllWidgetsAsync(context, goAsync());
    }

    public static void renderAll(Context ctx, AppWidgetManager mgr, int[] ids, JSONObject snap, boolean loading) {
        if (ids == null) return;
        for (int appWidgetId : ids) {
            RemoteViews rv = buildViews(ctx, snap, loading);
            mgr.updateAppWidget(appWidgetId, rv);
        }
    }

    private static RemoteViews buildViews(Context ctx, JSONObject snap, boolean loading) {
        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_pc_speed);

        double ct2aRate = snap != null ? snap.optDouble("ct2aRate", 0.0) : 0.0;
        long ct2aToday = snap != null ? snap.optLong("ct2aToday", 0) : 0;
        double aptmRate = snap != null ? snap.optDouble("aptmRate", 0.0) : 0.0;
        long aptmToday = snap != null ? snap.optLong("aptmToday", 0) : 0;
        String others = snap != null ? snap.optString("othersSummary", "") : "";
        String updatedAt = snap != null ? snap.optString("updatedAt", "--:--:--") : "--:--:--";
        boolean speedsOk = snap != null && snap.optBoolean("speedsOk", false);

        PhoneSignWidgetProvider.bindPill(rv, R.id.pc_pill_1, R.id.pc_p1_rate, R.id.pc_p1_cnt, ct2aRate, ct2aToday);
        PhoneSignWidgetProvider.bindPill(rv, R.id.pc_pill_2, R.id.pc_p2_rate, R.id.pc_p2_cnt, aptmRate, aptmToday);

        rv.setTextViewText(R.id.pc_btn_refresh, loading ? "…" : "↻");

        if (speedsOk && !others.isEmpty()) {
            rv.setTextViewText(R.id.pc_others, others + "  ·  " + updatedAt);
        } else {
            rv.setTextViewText(R.id.pc_others, "Hub :18610 chưa phản hồi  ·  " + updatedAt);
        }

        // Refresh button -> refreshes both widgets
        Intent refreshIntent = new Intent(ctx, PhoneSignWidgetProvider.class);
        refreshIntent.setAction(PhoneSignWidgetProvider.ACTION_REFRESH);
        PendingIntent refreshPi = PendingIntent.getBroadcast(
                ctx, 3001, refreshIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.pc_btn_refresh, refreshPi);

        // Tap pills -> open companion app
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
                ctx, 3002, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        rv.setOnClickPendingIntent(R.id.pc_pill_1, openPi);
        rv.setOnClickPendingIntent(R.id.pc_pill_2, openPi);
        rv.setOnClickPendingIntent(R.id.pc_others, openPi);

        return rv;
    }
}
