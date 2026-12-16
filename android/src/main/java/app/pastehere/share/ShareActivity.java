package app.pastehere.share;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ShareActivity extends Activity {
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ArrayList<Uri> files = new ArrayList<>();
    private InputStream stream;
    private int current = -1;
    private WebView web;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        String origin = BuildConfig.ORIGIN;
        Uri site = Uri.parse(origin);
        if (!"https".equals(site.getScheme()) || site.getHost() == null ||
                !origin.equals("https://" + site.getEncodedAuthority()) || site.getUserInfo() != null ||
                origin.contains("*")) {
            throw new IllegalArgumentException("Expected an HTTPS origin");
        }

        web = new WebView(this);
        setContentView(web);
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return !site.getScheme().equals(url.getScheme()) ||
                        !site.getEncodedAuthority().equals(url.getEncodedAuthority());
            }
        });

        Intent intent = getIntent();
        boolean multiple = Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction());
        if (multiple || Intent.ACTION_SEND.equals(intent.getAction())) {
            if (multiple) {
                ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) files.addAll(list);
            } else {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) files.add(uri);
            }
            for (Uri uri : files) {
                if (uri == null || !"content".equals(uri.getScheme())) {
                    finish();
                    return;
                }
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(web, "PasteHereReceiver", Collections.singleton(origin),
                    (view, message, source, mainFrame, reply) -> {
                        if (!mainFrame) return;
                        String command = message.getData();
                        if ("close".equals(command)) {
                            finish();
                            return;
                        }
                        // Content providers can block. Read only one chunk per request so a
                        // large attachment never fills the WebView message queue.
                        io.execute(() -> {
                            try {
                                String result = read(command);
                                runOnUiThread(() -> { if (!isDestroyed()) reply.postMessage(result); });
                            } catch (Exception ignored) {
                                closeStream();
                                runOnUiThread(() -> { if (!isDestroyed()) reply.postMessage("error"); });
                            }
                        });
                    });
            } else {
                finish();
                return;
            }
        }
        web.loadUrl(origin + "/");
    }

    private String read(String command) throws Exception {
        if ("preview".equals(command)) {
            closeStream();
            JSONArray names = new JSONArray();
            for (Uri uri : files) {
                String name = "attachment";
                try (Cursor cursor = getContentResolver().query(uri,
                        new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) name = cursor.getString(0);
                }
                names.put(new JSONObject().put("name", name).put("type", getContentResolver().getType(uri)));
            }
            CharSequence text = getIntent().getCharSequenceExtra(Intent.EXTRA_TEXT);
            return new JSONObject().put("text", text == null ? "" : text.toString())
                    .put("files", names).toString();
        }
        int index = Integer.parseInt(command);
        if (index != current || stream == null) {
            closeStream();
            stream = getContentResolver().openInputStream(files.get(index));
            current = index;
        }
        byte[] buffer = new byte[128 * 1024];
        int count = stream.read(buffer);
        if (count < 0) {
            closeStream();
            return "";
        }
        return Base64.encodeToString(buffer, 0, count, Base64.NO_WRAP);
    }

    private void closeStream() {
        if (stream != null) {
            try { stream.close(); } catch (Exception ignored) {}
            stream = null;
        }
    }

    @Override protected void onDestroy() {
        web.destroy();
        io.execute(this::closeStream);
        io.shutdown();
        super.onDestroy();
    }
}
