package com.aptm.phonesignwidget;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

public class DataRepository {
    private static final String PREFS = "psign_widget_prefs";
    private static final String KEY_SNAPSHOT = "snapshot_json";
    private static final String KEY_PREV_OK = "prev_ok_posts";
    private static final String KEY_PREV_TS = "prev_ok_ts";
    private static final String KEY_LAST_RATE = "last_rate_pm";

    private static final String MASTER_BASE = "http://127.0.0.1:18080";
    private static final String DB_BASE = "http://127.0.0.1:3000";
    private static final String HUB_BASE = "http://127.0.0.1:18610";
    private static final String MASTER_SECRET = "ThinAPTM";
    private static final String DB_API_KEY = "shopee_secret_2026";

    private static final ExecutorService POOL = Executors.newFixedThreadPool(4);

    public static JSONObject loadSnapshot(Context ctx) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_SNAPSHOT, null);
            if (raw != null && !raw.isEmpty()) return new JSONObject(raw);
        } catch (Exception ignored) {}
        return null;
    }

    public static JSONObject fetchAndSave(Context ctx) {
        JSONObject snap = new JSONObject();
        long now = System.currentTimeMillis();
        String timeStr = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date(now));

        // Read Master's own battery & temperature locally via sticky broadcast
        int masterBat = -1;
        double masterTemp = -1;
        boolean masterAc = false;
        try {
            Intent bat = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bat != null) {
                int lvl = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (lvl >= 0 && scale > 0) masterBat = (lvl * 100) / scale;
                int t10 = bat.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1000);
                if (t10 > -500) masterTemp = t10 / 10.0;
                int plugged = bat.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
                masterAc = plugged != 0;
            }
        } catch (Exception ignored) {}

        Future<String> fDev = POOL.submit(new Callable<String>() {
            @Override public String call() {
                return httpGet(MASTER_BASE + "/api/config/adb/devices", "x-secret-key", MASTER_SECRET, 3000, 11000);
            }
        });
        Future<String> fStats = POOL.submit(new Callable<String>() {
            @Override public String call() {
                return httpGet(MASTER_BASE + "/api/routing_stats", "x-secret-key", MASTER_SECRET, 2500, 5000);
            }
        });
        Future<String> fDb = POOL.submit(new Callable<String>() {
            @Override public String call() {
                return httpGet(DB_BASE + "/api/stats", "x-api-key", DB_API_KEY, 2000, 4000);
            }
        });
        Future<String> fSpeeds = POOL.submit(new Callable<String>() {
            @Override public String call() {
                return httpGet(HUB_BASE + "/api/hub/machine-speeds", "x-api-key", MASTER_SECRET, 2500, 12000);
            }
        });

        String devRaw = safeGet(fDev);
        String statsRaw = safeGet(fStats);
        String dbRaw = safeGet(fDb);
        String speedsRaw = safeGet(fSpeeds);

        boolean masterOk = false;
        boolean dbOk = false;
        long totalProducts = -1;
        String errorMsg = "";

        if (dbRaw != null) {
            try {
                JSONObject dj = new JSONObject(dbRaw);
                if (dj.optBoolean("success", false)) {
                    dbOk = true;
                    JSONObject st = dj.optJSONObject("stats");
                    if (st != null) totalProducts = st.optLong("totalProducts", -1);
                }
            } catch (Exception ignored) {}
        }

        // Parse PC machine speeds (/api/hub/machine-speeds)
        boolean speedsOk = false;
        long pcTotalToday = 0;
        double ct2aRate = 0.0;
        long ct2aToday = 0;
        double aptmRate = 0.0;
        long aptmToday = 0;
        List<JSONObject> otherMachines = new ArrayList<>();

        if (speedsRaw != null) {
            try {
                JSONObject spj = new JSONObject(speedsRaw);
                if (spj.optBoolean("success", false)) {
                    speedsOk = true;
                    pcTotalToday = spj.optLong("total_today", 0);
                    JSONArray mRows = spj.optJSONArray("rows");
                    if (mRows != null) {
                        for (int i = 0; i < mRows.length(); i++) {
                            JSONObject mr = mRows.optJSONObject(i);
                            if (mr == null) continue;
                            String rawName = mr.optString("claimed_by", "").trim();
                            int c3 = mr.optInt("c3", 0);
                            int c5 = mr.optInt("c5", 0);
                            long cToday = mr.optLong("c_today", 0);
                            int secAgo = mr.optInt("sec_ago", 99999);
                            double vidPm = c3 > 0 ? (c3 / 3.0) : (c5 > 0 && secAgo <= 300 ? (c5 / 5.0) : 0.0);

                            String upper = rawName.toUpperCase(Locale.US);
                            if (upper.contains("CT2A")) {
                                ct2aRate = vidPm;
                                ct2aToday = cToday;
                            } else if (upper.contains("APTM")) {
                                aptmRate = vidPm;
                                aptmToday = cToday;
                            } else if (!rawName.isEmpty()) {
                                JSONObject om = new JSONObject();
                                om.put("label", shortenPcName(rawName));
                                om.put("rate", vidPm);
                                om.put("today", cToday);
                                otherMachines.add(om);
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
        }

        Collections.sort(otherMachines, new Comparator<JSONObject>() {
            @Override public int compare(JSONObject a, JSONObject b) {
                double ra = a.optDouble("rate", 0.0);
                double rb = b.optDouble("rate", 0.0);
                if (ra != rb) return Double.compare(rb, ra);
                return Long.compare(b.optLong("today", 0), a.optLong("today", 0));
            }
        });

        StringBuilder othersSummary = new StringBuilder();
        if (speedsOk) {
            othersSummary.append("Hôm nay ").append(String.format(Locale.US, "%,d", pcTotalToday));
            for (JSONObject om : otherMachines) {
                String lbl = om.optString("label", "");
                double r = om.optDouble("rate", 0.0);
                long td = om.optLong("today", 0);
                othersSummary.append(" · ").append(lbl);
                if (r >= 0.1) {
                    othersSummary.append(String.format(Locale.US, " %.1f/p", r));
                }
                if (td > 0) {
                    othersSummary.append(" (").append(formatCompactCount(td)).append(")");
                }
            }
        }

        String othersSummaryStr = othersSummary.toString();
        if (!speedsOk) {
            JSONObject prev = loadSnapshot(ctx);
            if (prev != null && prev.optBoolean("speedsOk", false)) {
                speedsOk = true;
                pcTotalToday = prev.optLong("pcTotalToday", 0);
                ct2aRate = prev.optDouble("ct2aRate", 0.0);
                ct2aToday = prev.optLong("ct2aToday", 0);
                aptmRate = prev.optDouble("aptmRate", 0.0);
                aptmToday = prev.optLong("aptmToday", 0);
                othersSummaryStr = prev.optString("othersSummary", "");
            }
        }

        Set<String> busyUrls = new HashSet<>();
        Map<String, JSONObject> portBySerial = new HashMap<>();
        int queueLen = 0;
        int busyCount = 0;
        long totalOkPosts = 0;
        int droppedTimeout = 0;

        if (statsRaw != null) {
            try {
                JSONObject sj = new JSONObject(statsRaw);
                queueLen = sj.optInt("waitQueueLength", 0);
                droppedTimeout = sj.optInt("droppedTimeoutCount", 0);
                JSONArray busyArr = sj.optJSONArray("busyUrls");
                if (busyArr != null) {
                    busyCount = busyArr.length();
                    for (int i = 0; i < busyArr.length(); i++) {
                        busyUrls.add(busyArr.optString(i, ""));
                    }
                }
                JSONArray ports = sj.optJSONArray("ports");
                if (ports != null) {
                    for (int i = 0; i < ports.length(); i++) {
                        JSONObject p = ports.optJSONObject(i);
                        if (p == null) continue;
                        String ser = p.optString("serial", "");
                        if (!ser.isEmpty()) portBySerial.put(ser, p);
                        totalOkPosts += p.optLong("successPosts", 0);
                    }
                }
            } catch (Exception ignored) {}
        }

        // Compute live PhoneSign posts/min from delta
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        double ratePerMin = 0.0;
        if (statsRaw != null) {
            long prevOk = sp.getLong(KEY_PREV_OK, -1);
            long prevTs = sp.getLong(KEY_PREV_TS, 0);
            long dt = now - prevTs;
            if (prevOk >= 0 && dt >= 5000 && dt <= 600000 && totalOkPosts >= prevOk) {
                ratePerMin = ((totalOkPosts - prevOk) * 60000.0) / dt;
                sp.edit()
                    .putLong(KEY_PREV_OK, totalOkPosts)
                    .putLong(KEY_PREV_TS, now)
                    .putFloat(KEY_LAST_RATE, (float) ratePerMin)
                    .apply();
            } else if (prevOk >= 0 && dt < 5000 && totalOkPosts >= prevOk) {
                ratePerMin = sp.getFloat(KEY_LAST_RATE, 0f);
            } else {
                sp.edit()
                    .putLong(KEY_PREV_OK, totalOkPosts)
                    .putLong(KEY_PREV_TS, now)
                    .putFloat(KEY_LAST_RATE, 0f)
                    .apply();
            }
        }

        int totalCount = 0;
        int selectedCount = 0;
        int readyCount = 0;
        int stallCount = 0;
        int nonCompliant = 0;
        List<JSONObject> rows = new ArrayList<>();

        if (devRaw != null) {
            try {
                JSONObject dj = new JSONObject(devRaw);
                masterOk = true;
                nonCompliant = dj.optInt("nonCompliantCount", 0);
                JSONArray devs = dj.optJSONArray("devices");
                if (devs != null) {
                    totalCount = devs.length();
                    for (int i = 0; i < devs.length(); i++) {
                        JSONObject d = devs.optJSONObject(i);
                        if (d == null) continue;
                        String serial = d.optString("serial", "");
                        String ip = d.optString("ip", "");
                        String url = d.optString("url", "");
                        String model = d.optString("model", "Phone");
                        boolean selected = d.optBoolean("selected", false);
                        boolean sdkReady = d.optBoolean("sdkReady", false);
                        boolean busy = busyUrls.contains(url);
                        String stall = d.isNull("stallReason") ? "" : d.optString("stallReason", "");
                        int bat = d.isNull("batteryLevel") ? -1 : d.optInt("batteryLevel", -1);
                        double temp = d.isNull("tempC") ? -1.0 : d.optDouble("tempC", -1.0);
                        boolean complianceOk = d.optBoolean("complianceOk", true);

                        if (!complianceOk && stall.isEmpty()) {
                            stall = d.optString("complianceError", "Sai phiên bản APK");
                        }

                        boolean isStalled = selected && (!sdkReady || !stall.isEmpty() || !complianceOk);
                        if (selected) {
                            selectedCount++;
                            if (!isStalled && sdkReady) readyCount++;
                            if (isStalled) stallCount++;
                        }

                        JSONObject p = portBySerial.get(serial);
                        long okPosts = p != null ? p.optLong("successPosts", 0) : 0;
                        long totPosts = p != null ? p.optLong("createposts", 0) : 0;

                        int sortKey;
                        String state;
                        if (!selected) {
                            sortKey = 3;
                            state = "OFF";
                        } else if (isStalled) {
                            sortKey = 0;
                            state = "ERR";
                        } else if (busy) {
                            sortKey = 1;
                            state = "BUSY";
                        } else {
                            sortKey = 2;
                            state = "OK";
                        }

                        JSONObject row = new JSONObject();
                        row.put("name", formatShortName(model, serial, ip));
                        row.put("state", state);
                        row.put("sortKey", sortKey);
                        row.put("power", formatPower(bat, temp));
                        row.put("powerWarn", (temp >= 43.0) || (temp >= 0 && bat >= 0 && bat < 25));
                        row.put("posts", formatPosts(okPosts, totPosts));
                        row.put("err", isStalled ? (!stall.isEmpty() ? stall : "Chưa sẵn sàng (:8080)") : "");
                        rows.add(row);
                    }
                }
            } catch (Exception e) {
                errorMsg = "Lỗi parse JSON: " + e.getMessage();
            }
        } else {
            errorMsg = "Master :18080 không phản hồi";
        }

        Collections.sort(rows, new Comparator<JSONObject>() {
            @Override public int compare(JSONObject a, JSONObject b) {
                int ka = a.optInt("sortKey", 9);
                int kb = b.optInt("sortKey", 9);
                if (ka != kb) return Integer.compare(ka, kb);
                return a.optString("name", "").compareTo(b.optString("name", ""));
            }
        });

        JSONArray sortedArr = new JSONArray();
        for (JSONObject r : rows) sortedArr.put(r);

        try {
            snap.put("updatedAt", timeStr);
            snap.put("masterOk", masterOk);
            snap.put("dbOk", dbOk);
            snap.put("totalProducts", totalProducts);
            snap.put("masterBat", masterBat);
            snap.put("masterTemp", masterTemp);
            snap.put("masterAc", masterAc);
            snap.put("readyCount", readyCount);
            snap.put("selectedCount", selectedCount);
            snap.put("totalCount", totalCount);
            snap.put("stallCount", stallCount);
            snap.put("nonCompliant", nonCompliant);
            snap.put("busyCount", busyCount);
            snap.put("queueLen", queueLen);
            snap.put("droppedTimeout", droppedTimeout);
            snap.put("ratePerMin", ratePerMin);
            snap.put("errorMsg", errorMsg);
            snap.put("speedsOk", speedsOk);
            snap.put("pcTotalToday", pcTotalToday);
            snap.put("ct2aRate", ct2aRate);
            snap.put("ct2aToday", ct2aToday);
            snap.put("aptmRate", aptmRate);
            snap.put("aptmToday", aptmToday);
            snap.put("othersSummary", othersSummaryStr);
            snap.put("rows", sortedArr);

            sp.edit().putString(KEY_SNAPSHOT, snap.toString()).apply();
        } catch (Exception ignored) {}

        return snap;
    }

    private static String shortenPcName(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.toUpperCase(Locale.US).startsWith("DESKTOP-")) {
            String tail = s.substring(8);
            return tail.length() > 4 ? tail.substring(0, 4) : tail;
        }
        if (s.toUpperCase(Locale.US).startsWith("XEON-")) {
            return s.substring(5);
        }
        if (s.endsWith("-PC") || s.endsWith("-pc")) {
            return s.substring(0, s.length() - 3);
        }
        return s.length() > 8 ? s.substring(0, 8) : s;
    }

    private static String formatCompactCount(long n) {
        if (n >= 10000) return String.format(Locale.US, "%.1fk", n / 1000.0);
        if (n >= 1000) return String.format(Locale.US, "%.1fk", n / 1000.0);
        return String.valueOf(n);
    }

    private static String formatShortName(String model, String serial, String ip) {
        String lastOctet = "";
        if (ip != null && ip.contains(".")) {
            lastOctet = "." + ip.substring(ip.lastIndexOf('.') + 1);
        }
        String m = model == null ? "" : model.trim();
        if (m.toUpperCase(Locale.US).contains("TIGER")) {
            String tail = serial != null && serial.length() >= 4
                    ? serial.substring(serial.length() - 4).replaceFirst("^0+", "")
                    : "";
            if (tail.isEmpty()) tail = "10";
            return "T10-" + tail + " " + lastOctet;
        }
        if (m.startsWith("SM-")) {
            m = m.substring(3);
        }
        return m + " " + lastOctet;
    }

    private static String formatPower(int bat, double temp) {
        if (temp < 0) {
            if (bat <= 0) return "DC 4.4V";
            return bat + "% DC";
        }
        String b = bat >= 0 ? (bat + "%") : "--";
        String t = String.format(Locale.US, "%.0f°", temp);
        return b + " " + t;
    }

    private static String formatPosts(long ok, long tot) {
        if (tot <= 0) return "0/0";
        double pct = (100.0 * ok) / tot;
        String okStr;
        if (ok >= 10000) {
            okStr = String.format(Locale.US, "%.1fk", ok / 1000.0);
        } else if (ok >= 1000) {
            okStr = String.format(Locale.US, "%.2fk", ok / 1000.0);
        } else {
            okStr = String.valueOf(ok);
        }
        if (pct >= 99.95) return okStr + " 100%";
        return String.format(Locale.US, "%s %.1f%%", okStr, pct);
    }

    private static String safeGet(Future<String> f) {
        try {
            return f.get();
        } catch (Exception e) {
            return null;
        }
    }

    private static String httpGet(String urlStr, String hdrName, String hdrVal, int connTimeout, int readTimeout) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(urlStr);
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setUseCaches(false);
            if (hdrName != null && hdrVal != null) {
                conn.setRequestProperty(hdrName, hdrVal);
            }
            int code = conn.getResponseCode();
            if (code != 200) return null;
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[4096];
            int n;
            while ((n = br.read(buf)) != -1) {
                sb.append(buf, 0, n);
            }
            br.close();
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
