package io.xwcode.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;

public final class MainActivity extends Activity {
    private static final int PICK_IMAGES = 1;
    private WebView page;
    private ServerAddress server;
    private ValueCallback<Uri[]> pendingFiles;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        ServerAddress saved = ServerAddress.parse(getPreferences(MODE_PRIVATE).getString("origin", null));
        if (saved == null) showAddresses("", null);
        else open(saved);
    }

    private void showAddresses(String initial, String failure) {
        WebView previous = page;
        page = null;
        setContentView(R.layout.server_picker);
        if (previous != null) {
            previous.stopLoading();
            previous.destroy();
        }
        finishFiles(null);
        EditText address = findViewById(R.id.address);
        address.setText(initial);
        if (failure != null) {
            TextView hint = findViewById(R.id.hint);
            hint.setText(failure);
        }
        Runnable connect = () -> {
            ServerAddress next = ServerAddress.parse(address.getText().toString());
            if (next == null) {
                address.setError("请填写完整的 HTTP 或 HTTPS 地址和端口");
                return;
            }
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
            open(next);
        };
        findViewById(R.id.connect).setOnClickListener(v -> connect.run());
        address.setOnEditorActionListener((v, action, key) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            connect.run();
            return true;
        });
    }

    private void open(ServerAddress target) {
        server = target;
        page = new WebView(this);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " XWCodeMobile/1.0");
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                ServerAddress destination = ServerAddress.parse(request.getUrl().toString());
                if (destination == null) return true;
                if (target.origin.equals(destination.origin)) return false;
                if (request.hasGesture()) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (ActivityNotFoundException ignored) {
                        Toast.makeText(MainActivity.this, "未找到可打开链接的浏览器", Toast.LENGTH_SHORT).show();
                    }
                } else {
                    failed(view, "网页已跳转到其他服务器，请核对并填写最终的服务地址。");
                }
                return true;
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed(view, "未能打开服务。请检查网络、服务地址和证书，然后重新连接。");
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) failed(view, "服务返回 HTTP " + response.getStatusCode() + "，请核对地址后重新连接。");
            }

            @Override public void onPageFinished(WebView view, String url) {
                ServerAddress loaded = ServerAddress.parse(url);
                if (view == page && loaded != null && target.origin.equals(loaded.origin)) {
                    getPreferences(MODE_PRIVATE).edit().putString("origin", target.origin).apply();
                }
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                finishFiles(null);
                pendingFiles = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("image/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(pick, PICK_IMAGES);
                } catch (ActivityNotFoundException ignored) {
                    finishFiles(null);
                }
                return true;
            }
        });
        setContentView(page);
        page.loadUrl(target.url);
    }

    private void failed(WebView view, String message) {
        view.post(() -> {
            if (view == page) showAddresses(server.url, message);
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_IMAGES) return;
        ArrayList<Uri> images = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip == null) addContent(images, data.getData());
            else for (int i = 0; i < clip.getItemCount(); i++) addContent(images, clip.getItemAt(i).getUri());
        }
        finishFiles(images.isEmpty() ? null : images.toArray(new Uri[0]));
    }

    private static void addContent(ArrayList<Uri> images, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme())) images.add(uri);
    }

    private void finishFiles(Uri[] result) {
        if (pendingFiles != null) {
            pendingFiles.onReceiveValue(result);
            pendingFiles = null;
        }
    }

    @Override public void onBackPressed() {
        if (page == null) super.onBackPressed();
        else if (page.canGoBack()) page.goBack();
        else showAddresses(server.origin, null);
    }

    @Override protected void onDestroy() {
        finishFiles(null);
        super.onDestroy();
    }
}
