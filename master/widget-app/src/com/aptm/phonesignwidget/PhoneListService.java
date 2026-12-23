package com.aptm.phonesignwidget;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

public class PhoneListService extends RemoteViewsService {
    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new PhoneListFactory(getApplicationContext());
    }

    private static class PhoneListFactory implements RemoteViewsFactory {
        private final Context ctx;
        private final List<JSONObject> items = new ArrayList<>();

        PhoneListFactory(Context ctx) {
            this.ctx = ctx;
        }

        @Override public void onCreate() {
            reloadFromCache();
        }

        @Override public void onDataSetChanged() {
            reloadFromCache();
        }

        private void reloadFromCache() {
            items.clear();
            JSONObject snap = DataRepository.loadSnapshot(ctx);
            if (snap == null) return;
            JSONArray rows = snap.optJSONArray("rows");
            if (rows == null) return;
            for (int i = 0; i < rows.length(); i++) {
                JSONObject r = rows.optJSONObject(i);
                if (r != null) items.add(r);
            }
        }

        @Override public void onDestroy() { items.clear(); }
        @Override public int getCount() { return items.size(); }

        @Override
        public RemoteViews getViewAt(int position) {
            RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_phone_item);
            if (position < 0 || position >= items.size()) return rv;

            JSONObject row = items.get(position);
            String state = row.optString("state", "OK");
            String name = row.optString("name", "");
            String power = row.optString("power", "--");
            boolean powerWarn = row.optBoolean("powerWarn", false);
            String posts = row.optString("posts", "0/0");
            String err = row.optString("err", "");

            rv.setTextViewText(R.id.row_name, name);
            rv.setTextViewText(R.id.row_power, power);
            rv.setTextViewText(R.id.row_posts, posts);
            rv.setTextColor(R.id.row_power, powerWarn ? Color.parseColor("#FBBF24") : Color.parseColor("#94A3B8"));

            if ("ERR".equals(state)) {
                rv.setInt(R.id.row_root, "setBackgroundResource", R.drawable.bg_row_err);
                rv.setImageViewResource(R.id.row_dot, R.drawable.dot_red);
                rv.setTextViewText(R.id.row_badge, "TREO");
                rv.setTextColor(R.id.row_badge, Color.parseColor("#F87171"));
                rv.setTextColor(R.id.row_name, Color.parseColor("#FEE2E2"));
            } else if ("BUSY".equals(state)) {
                rv.setInt(R.id.row_root, "setBackgroundResource", R.drawable.bg_row_ok);
                rv.setImageViewResource(R.id.row_dot, R.drawable.dot_blue);
                rv.setTextViewText(R.id.row_badge, "KÝ");
                rv.setTextColor(R.id.row_badge, Color.parseColor("#38BDF8"));
                rv.setTextColor(R.id.row_name, Color.parseColor("#F1F5F9"));
            } else if ("OFF".equals(state)) {
                rv.setInt(R.id.row_root, "setBackgroundResource", R.drawable.bg_row_off);
                rv.setImageViewResource(R.id.row_dot, R.drawable.dot_gray);
                rv.setTextViewText(R.id.row_badge, "TẮT");
                rv.setTextColor(R.id.row_badge, Color.parseColor("#64748B"));
                rv.setTextColor(R.id.row_name, Color.parseColor("#94A3B8"));
            } else {
                rv.setInt(R.id.row_root, "setBackgroundResource", R.drawable.bg_row_ok);
                rv.setImageViewResource(R.id.row_dot, R.drawable.dot_green);
                rv.setTextViewText(R.id.row_badge, "OK");
                rv.setTextColor(R.id.row_badge, Color.parseColor("#10B981"));
                rv.setTextColor(R.id.row_name, Color.parseColor("#F1F5F9"));
            }

            if (err != null && !err.isEmpty()) {
                rv.setViewVisibility(R.id.row_err, View.VISIBLE);
                rv.setTextViewText(R.id.row_err, "⚠ " + err);
            } else {
                rv.setViewVisibility(R.id.row_err, View.GONE);
            }

            Intent fillIn = new Intent();
            rv.setOnClickFillInIntent(R.id.row_root, fillIn);
            return rv;
        }

        @Override public RemoteViews getLoadingView() { return null; }
        @Override public int getViewTypeCount() { return 1; }
        @Override public long getItemId(int position) { return position; }
        @Override public boolean hasStableIds() { return false; }
    }
}
