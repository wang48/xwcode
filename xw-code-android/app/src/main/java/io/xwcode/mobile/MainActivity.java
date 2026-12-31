package io.xwcode.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Objects;

public final class MainActivity extends Activity {
    private static final int PICK_IMAGES = 1;
    private static final String PICKER = "file:///android_asset/connect.html";
    private WebView page;
    private ServerAddress server;
    private ValueCallback<Uri[]> pendingFiles;
    private boolean hasRemoteDocument;
    private boolean checkingLeave;
    private AlertDialog leaveDialog;

    private String barsScript;
    private String remoteScript;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        barsScript = asset("android-bars.js");
        remoteScript = asset("shell.js") + "\n" + barsScript;
        ServerAddress saved = ServerAddress.parse(getPreferences(MODE_PRIVATE).getString("origin", null));
        if (saved == null) showAddresses("", null, null);
        else open(saved);
    }

    private String asset(String name) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                getAssets().open(name), StandardCharsets.UTF_8))) {
            StringBuilder script = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) script.append(line).append('\n');
            return script.toString();
        } catch (IOException missingAsset) {
            throw new IllegalStateException("Missing app asset " + name, missingAsset);
        }
    }

    private static boolean validPreference(String value) {
        return "system".equals(value) || "light".equals(value) || "dark".equals(value);
    }

    private boolean saveAppearance(Uri command) {
        if (!"xwcode".equals(command.getScheme()) || !"appearance".equals(command.getHost())) return false;
        String choice = command.getQueryParameter("value");
        if (validPreference(choice)) getPreferences(MODE_PRIVATE).edit().putString("theme", choice).apply();
        return true;
    }

    private boolean systemDark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
    }

    private void configureDocument(WebView view, String script) {
        String choice = getPreferences(MODE_PRIVATE).getString("theme", null);
        view.evaluateJavascript("window.xwNativeSystemDark=" + systemDark() + ";"
                + (validPreference(choice) ? "window.xwNativeThemePreference='" + choice + "';" : "")
                + "window.dispatchEvent(new Event('xw-native-preference'));\n" + script, null);
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (page != null && (server == null || sameOrigin(page.getUrl()))) configureDocument(page, "");
    }

    private void applySurface(WebView view, int color) {
        view.setBackgroundColor(color);
        getWindow().setBackgroundDrawable(new ColorDrawable(color));
        getWindow().setStatusBarColor(color);
        boolean light = Color.luminance(color) > 0.45;
        View decor = getWindow().getDecorView();
        int flags = decor.getSystemUiVisibility() & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) {
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().setNavigationBarColor(light && Build.VERSION.SDK_INT < 26 ? Color.BLACK : color);
        decor.setSystemUiVisibility(flags);
    }

    private void releasePage(WebView view, boolean stopLoading) {
        if (view == null) return;
        view.setWebChromeClient(null);
        view.setWebViewClient(null);
        view.removeJavascriptInterface("XWSystemBars");
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        if (stopLoading) view.stopLoading();
        view.destroy();
    }

    private class PageClient extends WebViewClient {
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != page) return true;
            ServerAddress retry = server;
            page = null;
            hasRemoteDocument = false;
            checkingLeave = false;
            finishFiles(null);
            releasePage(view, false);
            if (!isFinishing() && !isDestroyed()) {
                String address = retry == null
                        ? getPreferences(MODE_PRIVATE).getString("origin", "") : retry.origin;
                showAddresses(address, "网页已关闭，请重新连接。未发送的草稿可能已被系统清除。", retry);
            }
            return true;
        }
    }

    private WebView replacePage(ServerAddress target) {
        WebView previous = page;
        server = target;
        hasRemoteDocument = false;
        WebView view = new WebView(this);
        page = view;
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(target == null);
        settings.setUserAgentString(settings.getUserAgentString() + " XWCodeMobile/1.0");
        // This bridge can only paint the system bars; navigation is handled by the main-frame client.
        view.addJavascriptInterface(new Object() {
            @JavascriptInterface public void color(String css) {
                if (css == null || !css.matches("#[0-9a-fA-F]{6}")) return;
                runOnUiThread(() -> { if (view == page) applySurface(view, Color.parseColor(css)); });
            }
        }, "XWSystemBars");
        applySurface(view, systemDark() ? 0xff1b1c1d : 0xfff5f5f4);
        checkingLeave = false;
        if (leaveDialog != null) leaveDialog.dismiss();
        if (previous != null) {
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(previous.getWindowToken(), 0);
        }
        setContentView(view);
        if (previous != null) {
            finishFiles(null);
            releasePage(previous, true);
        }
        return view;
    }

    private void showAddresses(String initial, String failure, ServerAddress retry) {
        WebView picker = replacePage(null);
        picker.setWebViewClient(new PageClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (view != page || !request.isForMainFrame()) return true;
                String loaded = view.getUrl();
                if (loaded == null || !PICKER.equals(Uri.parse(loaded).buildUpon().fragment(null).build().toString())) return true;
                Uri command = request.getUrl();
                if (saveAppearance(command)) return true;
                if ("xwcode".equals(command.getScheme())) {
                    ServerAddress next = null;
                    if ("connect".equals(command.getHost())) {
                        next = ServerAddress.parse(command.getQueryParameter("url"));
                        if (next == null) {
                            Toast.makeText(MainActivity.this, "请填写完整的 HTTP 或 HTTPS 地址", Toast.LENGTH_SHORT).show();
                        }
                    } else if ("retry".equals(command.getHost())) next = retry;
                    if (next != null) {
                        ServerAddress destination = next;
                        view.post(() -> { if (view == page) open(destination); });
                    }
                }
                return true;
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                if (view == page) configureDocument(view, barsScript);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (view == page) configureDocument(view, barsScript);
            }
        });
        String fragment = "address=" + Uri.encode(initial);
        if (failure != null) fragment += "&error=" + Uri.encode(failure);
        if (retry != null) fragment += "&retry=1";
        picker.loadUrl(PICKER + "#" + fragment);
    }

    private void open(ServerAddress target) {
        replacePage(target);
        page.setWebViewClient(new PageClient() {
            // A failed main-frame request can still deliver onPageFinished
            // before the posted transition to the picker runs.
            private boolean failedLoad;

            private void failed(WebView view, String message) {
                if (view != page || failedLoad) return;
                failedLoad = true;
                boolean guard = hasRemoteDocument;
                view.post(() -> {
                    if (view != page) return;
                    Runnable show = () -> showAddresses(target.origin, message, target);
                    if (guard) {
                        failedLoad = false;
                        requestLeave(view, false, show);
                    } else show.run();
                });
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                if (view != page) return true;
                Uri link = request.getUrl();
                if ("xwcode".equals(link.getScheme()) && !sameOrigin(view.getUrl())) return true;
                if (saveAppearance(link)) return true;
                if ("xwcode".equals(link.getScheme()) && "servers".equals(link.getHost())) {
                    ServerAddress proposed = ServerAddress.parse(link.getQueryParameter("address"));
                    String initial = proposed != null ? proposed.url : target.origin;
                    view.post(() -> requestLeave(view, false, () -> showAddresses(initial, null, null)));
                    return true;
                }
                ServerAddress destination = ServerAddress.parse(link.toString());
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

            @Override public void onPageCommitVisible(WebView view, String url) {
                if (view == page && !failedLoad && sameOrigin(url)) {
                    hasRemoteDocument = true;
                    configureDocument(view, remoteScript);
                }
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (view == page && !failedLoad && sameOrigin(url)) {
                    getPreferences(MODE_PRIVATE).edit().putString("origin", target.origin).apply();
                    hasRemoteDocument = true;
                    configureDocument(view, remoteScript);
                }
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (view != page || !sameOrigin(view.getUrl()) || isFinishing() || isDestroyed()) {
                    callback.onReceiveValue(null);
                    return true;
                }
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

        page.loadUrl(target.url);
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
        ValueCallback<Uri[]> callback = pendingFiles;
        pendingFiles = null;
        if (callback != null) callback.onReceiveValue(result);
    }

    private boolean sameOrigin(String url) {
        ServerAddress loaded = ServerAddress.parse(url);
        return server != null && loaded != null && server.origin.equals(loaded.origin);
    }

    private void requestLeave(WebView view, boolean back, Runnable leave) {
        if (view != page || checkingLeave || leaveDialog != null || isFinishing() || isDestroyed()) return;
        String url = view.getUrl();
        checkingLeave = true;
        // The result is JSON, not a Java string. Only an explicit clean report
        // permits replacement; old pages and script errors require consent.
        ValueCallback<String> checked = result -> {
            if (view != page || isFinishing() || isDestroyed()) return;
            checkingLeave = false;
            if (!Objects.equals(url, view.getUrl()) || "\"handled\"".equals(result)) return;
            if ("\"clean\"".equals(result)) {
                leave.run();
                return;
            }
            leaveDialog = new AlertDialog.Builder(this)
                    .setTitle("离开当前页面？")
                    .setMessage("离开会丢失未发送的文字、图片和其他草稿。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton("离开", (dialog, which) -> {
                        if (view == page && Objects.equals(url, view.getUrl())) leave.run();
                    })
                    .setOnDismissListener(dialog -> leaveDialog = null)
                    .show();
        };
        if (sameOrigin(url)) view.evaluateJavascript("window.xwNativeNavigation?.(" + back + ")", checked);
        else checked.onReceiveValue(null);
    }

    @Override public void onBackPressed() {
        if (server == null) super.onBackPressed();
        else if (!hasRemoteDocument) showAddresses(server.origin, null, null);
        else requestLeave(page, true, () -> {
            if (page.canGoBack()) page.goBack();
            else showAddresses(server.origin, null, null);
        });
    }

    @Override protected void onDestroy() {
        WebView previous = page;
        page = null;
        checkingLeave = false;
        hasRemoteDocument = false;
        if (leaveDialog != null) leaveDialog.dismiss();
        finishFiles(null);
        releasePage(previous, true);
        super.onDestroy();
    }
}
