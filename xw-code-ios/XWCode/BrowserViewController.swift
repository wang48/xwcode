import UIKit
import WebKit

final class BrowserViewController: UIViewController, WKNavigationDelegate {
    var startWithPicker = false
    var openExternalURL: (URL, @escaping (Bool) -> Void) -> Void = { url, completion in
        UIApplication.shared.open(url, completionHandler: completion)
    }
    private let addressKey = "serverOrigin"
    private let appearanceKey = "appearancePreference"
    private let pickerFile = Bundle.main.url(forResource: "connect", withExtension: "html")!
    private var browser: WKWebView?
    private var serverOrigin: URL?
    private var retryURL: URL?
    private var checkingLeave = false
    private var hasRemoteDocument = false
    private var colorObservers: [NSKeyValueObservation] = []
    private var statusBarStyle: UIStatusBarStyle = .default

    override var preferredStatusBarStyle: UIStatusBarStyle { statusBarStyle }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        if !startWithPicker, let saved = savedServer {
            open(saved)
        } else {
            showServers()
        }
    }

    private var savedServer: ServerAddress? {
        UserDefaults.standard.string(forKey: addressKey).flatMap { ServerAddress($0) }
    }

    private func newBrowser(remote: Bool) -> WKWebView {
        checkingLeave = false
        hasRemoteDocument = false
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
        colorObservers.removeAll()

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.applicationNameForUserAgent = "XWCodeMobile/1.0"
        configureScripts(configuration.userContentController, remote: remote)

        let web = WKWebView(frame: view.bounds, configuration: configuration)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        // The page uses viewport-fit=cover and CSS safe-area insets. WebKit
        // reports keyboard changes through visualViewport to the existing web UI.
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = remote
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.navigationDelegate = self
        browser = web
        view.addSubview(web)
        colorObservers = [
            web.observe(\.themeColor) { [weak self] web, _ in
                Task { @MainActor in self?.updateAppearance(web) }
            },
            web.observe(\.underPageBackgroundColor) { [weak self] web, _ in
                Task { @MainActor in self?.updateAppearance(web) }
            }
        ]
        return web
    }

    private func configureScripts(_ content: WKUserContentController, remote: Bool) {
        content.removeAllUserScripts()
        if let preference = UserDefaults.standard.string(forKey: appearanceKey),
           ["system", "dark", "light"].contains(preference) {
            content.addUserScript(WKUserScript(source: preferenceScript(preference),
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if remote, let file = Bundle.main.url(forResource: "shell", withExtension: "js"),
           let source = try? String(contentsOf: file, encoding: .utf8) {
            content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
    }

    private func preferenceScript(_ choice: String) -> String {
        "window.xwNativeThemePreference='\(choice)';window.dispatchEvent(new Event('xw-native-preference'));"
    }

    private func updateAppearance(_ web: WKWebView) {
        guard web === browser, web.url != nil else { return }
        let color = web.themeColor ?? web.underPageBackgroundColor ?? .systemBackground
        view.backgroundColor = color
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        if color.resolvedColor(with: traitCollection).getRed(&red, green: &green, blue: &blue, alpha: &alpha),
           alpha > 0.5 {
            statusBarStyle = red * 0.299 + green * 0.587 + blue * 0.114 > 0.5 ? .darkContent : .lightContent
        } else {
            statusBarStyle = .default
        }
        setNeedsStatusBarAppearanceUpdate()
    }

    private func open(_ server: ServerAddress) {
        serverOrigin = server.origin
        retryURL = server.url
        newBrowser(remote: true).load(URLRequest(url: server.url))
    }

    // Both the main-frame command and the home-screen shortcut come here.
    // WKWebView has no default JS confirm UI, and older pages have no report.
    func showServers(address: String? = nil, error: String? = nil) {
        guard hasRemoteDocument, let web = browser, let origin = serverOrigin else {
            loadPicker(address: address, error: error)
            return
        }
        guard !checkingLeave, presentedViewController == nil else { return }
        checkingLeave = true
        let url = web.url
        let checked = { [weak self, weak web] (result: Any?, _: Error?) in
            guard let self, let web, web === self.browser else { return }
            self.checkingLeave = false
            guard web.url == url, self.presentedViewController == nil else { return }
            if result as? String == "clean" {
                self.loadPicker(address: address, error: error)
                return
            }
            let alert = UIAlertController(title: "离开当前页面？", message: "离开会丢失未发送的文字、图片和其他草稿。", preferredStyle: .alert)
            alert.view.tintColor = .label
            alert.addAction(UIAlertAction(title: "取消", style: .cancel))
            alert.addAction(UIAlertAction(title: "离开", style: .destructive) { [weak self, weak web] _ in
                guard let self, let web, web === self.browser, web.url == url else { return }
                self.loadPicker(address: address, error: error)
            })
            self.present(alert, animated: true)
        }
        if url.flatMap({ ServerAddress($0.absoluteString) })?.origin == origin {
            web.evaluateJavaScript("window.xwNativeNavigation?.(false)", completionHandler: checked)
        } else {
            checked(nil, nil)
        }
    }

    private func loadPicker(address: String? = nil, error: String? = nil) {
        // Keep the full retry URL in memory only. A failed connection must
        // show its own origin, even if a different server worked last time.
        let failedOrigin = error == nil ? nil : serverOrigin
        serverOrigin = nil
        if failedOrigin == nil { retryURL = nil }
        var parameters = URLComponents()
        parameters.queryItems = [
            URLQueryItem(name: "address", value: address ?? failedOrigin?.absoluteString ?? savedServer?.origin.absoluteString ?? ""),
            URLQueryItem(name: "error", value: error ?? ""),
            URLQueryItem(name: "retry", value: retryURL == nil ? "0" : "1")
        ]
        var page = URLComponents(url: pickerFile, resolvingAgainstBaseURL: false)!
        page.percentEncodedFragment = parameters.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        newBrowser(remote: false).loadFileURL(page.url!, allowingReadAccessTo: pickerFile)
    }

    private func isPicker(_ url: URL?) -> Bool {
        guard let url, url.isFileURL else { return false }
        return url.standardizedFileURL.path == pickerFile.standardizedFileURL.path
    }

    private func handleCommand(_ url: URL, source: WKFrameInfo) {
        guard source.isMainFrame, let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
        let items = components.queryItems ?? []
        let local = serverOrigin == nil && isPicker(source.request.url)
        let remote = serverOrigin != nil && source.request.url.flatMap { ServerAddress($0.absoluteString) }?.origin == serverOrigin
        guard local || remote else { return }
        if url.host == "appearance",
           let choice = items.first(where: { $0.name == "value" })?.value,
           ["system", "dark", "light"].contains(choice), let browser {
            UserDefaults.standard.set(choice, forKey: appearanceKey)
            configureScripts(browser.configuration.userContentController, remote: remote)
            browser.evaluateJavaScript(preferenceScript(choice))
        } else if local {
            switch url.host {
            case "connect":
                let address = items.first { $0.name == "url" }?.value ?? ""
                if let server = ServerAddress(address) { open(server) }
                else { showServers(error: "请输入完整的 HTTP 或 HTTPS 服务器地址。") }
            case "retry":
                if let retryURL, let server = ServerAddress(retryURL.absoluteString) { open(server) }
                else { showServers() }
            default: break
            }
        } else if url.host == "servers" {
            showServers(address: items.first { $0.name == "address" }?.value)
        }
    }

    private func openExternal(_ url: URL, from web: WKWebView) {
        guard ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") else { return }
        let sourceURL = web.url
        openExternalURL(url) { [weak self, weak web] opened in
            guard !opened, let self, let web, web === self.browser, web.url == sourceURL,
                  self.presentedViewController == nil else { return }
            let alert = UIAlertController(title: "无法打开链接", message: "没有可用的应用打开此链接。你可以留在当前会话中继续操作。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default))
            self.present(alert, animated: true)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === browser, let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme?.lowercased() == "xwcode" {
            decisionHandler(.cancel)
            if action.targetFrame?.isMainFrame == true { handleCommand(url, source: action.sourceFrame) }
            return
        }
        if serverOrigin == nil {
            return decisionHandler(isPicker(url) && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
        }
        if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
        // Markdown links ask for a new window. Keep the live chat and its
        // drafts intact, including when the link uses this server's origin.
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { openExternal(url, from: webView) }
            return
        }
        if let address = ServerAddress(url.absoluteString), address.origin == serverOrigin {
            retryURL = url
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated {
            openExternal(url, from: webView)
        } else if action.targetFrame?.isMainFrame == true {
            showServers(error: "此链接指向其他服务器，请确认服务器地址。")
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard webView === browser else { return decisionHandler(.cancel) }
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse {
            guard let origin = serverOrigin, let url = http.url, ServerAddress(url.absoluteString)?.origin == origin else {
                decisionHandler(.cancel)
                showServers(error: "服务器地址已变更，请确认目标地址。")
                return
            }
            if !(200...299).contains(http.statusCode) || [204, 205].contains(http.statusCode) || !response.canShowMIMEType {
                decisionHandler(.cancel)
                showServers(error: "服务器返回 HTTP \(http.statusCode)。")
                return
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === browser, serverOrigin != nil { hasRemoteDocument = true }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        updateAppearance(webView)
        // Only the main-frame navigation that made it through response policy
        // may replace the last working server. Never persist pairing parameters.
        guard webView === browser, hasRemoteDocument, let origin = serverOrigin,
              let url = webView.url, ServerAddress(url.absoluteString)?.origin == origin else { return }
        UserDefaults.standard.set(origin.absoluteString, forKey: addressKey)
    }

    private func handleFailure(_ web: WKWebView, _ error: Error) {
        guard web === browser, serverOrigin != nil else { return }
        let failure = error as NSError
        guard !(failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled) else { return }
        showServers(error: "网页加载失败。\n" + failure.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(webView, error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(webView, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === browser else { return }
        loadPicker(error: serverOrigin == nil ? nil : "网页已关闭，请重新连接。")
    }
}
