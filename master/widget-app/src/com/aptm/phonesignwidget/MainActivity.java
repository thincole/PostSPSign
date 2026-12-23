package com.aptm.phonesignwidget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String MANAGE_URL = "http://127.0.0.1:18080/manage";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#111C33"));
            getWindow().setNavigationBarColor(Color.parseColor("#0B1220"));
        }

        webView = findViewById(R.id.web_manage);
        webView.setBackgroundColor(Color.parseColor("#0B1220"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.setWebViewClient(new WebViewClient());
        webView.loadUrl(MANAGE_URL);

        Button btnReload = findViewById(R.id.btn_reload);
        btnReload.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                webView.reload();
                triggerWidgetRefresh();
            }
        });

        Button btnPin = findViewById(R.id.btn_pin_widget);
        btnPin.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                pinWidget(PhoneSignWidgetProvider.class, "PhoneSign Status");
            }
        });

        Button btnPinPc = findViewById(R.id.btn_pin_pc);
        btnPinPc.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                pinWidget(MachineSpeedWidgetProvider.class, "Tốc độ PC (CT2A / APTM)");
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        triggerWidgetRefresh();
    }

    private void triggerWidgetRefresh() {
        Intent i = new Intent(this, PhoneSignWidgetProvider.class);
        i.setAction(PhoneSignWidgetProvider.ACTION_REFRESH);
        sendBroadcast(i);
    }

    private void pinWidget(Class<?> providerClass, String label) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(this);
            ComponentName provider = new ComponentName(this, providerClass);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && mgr.isRequestPinAppWidgetSupported()) {
                boolean ok = mgr.requestPinAppWidget(provider, null, null);
                if (!ok) {
                    Toast.makeText(this, "Nhấn giữ màn hình chính → Widget → " + label, Toast.LENGTH_LONG).show();
                }
            } else {
                Toast.makeText(this, "Nhấn giữ màn hình chính → Widget → " + label, Toast.LENGTH_LONG).show();
            }
        } catch (Exception e) {
            Toast.makeText(this, "Nhấn giữ màn hình chính → Widget → " + label, Toast.LENGTH_LONG).show();
        }
    }
}
