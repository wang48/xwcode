import UIKit
import WebKit

final class BrowserViewController: UIViewController, WKNavigationDelegate {
    private let serverOrigin: URL
    private let webView: WKWebView
    private let errorView = UIStackView()
    private let errorLabel = UILabel()
    private var retryURL: URL

    init(server: ServerAddress) {
        self.serverOrigin = server.origin
        self.retryURL = server.url
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "XWCodeMobile/1.0"
        webView = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("Use init(server:)") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = serverOrigin.host
        navigationItem.hidesBackButton = true
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "返回", style: .plain, target: self, action: #selector(goBack))
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "服务器", style: .plain, target: self, action: #selector(changeServer))
        view.backgroundColor = .systemBackground
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        errorLabel.font = .preferredFont(forTextStyle: .body)
        errorLabel.textAlignment = .center
        errorLabel.numberOfLines = 0
        let retry = UIButton(configuration: .filled())
        retry.setTitle("重试", for: .normal)
        retry.addTarget(self, action: #selector(loadPage), for: .touchUpInside)
        errorView.axis = .vertical
        errorView.spacing = 16
        errorView.addArrangedSubview(errorLabel)
        errorView.addArrangedSubview(retry)
        errorView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(errorView)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            webView.topAnchor.constraint(equalTo: safe.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            errorView.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            errorView.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            errorView.centerYAnchor.constraint(equalTo: safe.centerYAnchor)
        ])
        loadPage()
    }

    @objc private func loadPage() {
        errorView.isHidden = true
        webView.isHidden = false
        webView.load(URLRequest(url: retryURL))
    }

    @objc private func goBack() {
        if webView.canGoBack {
            errorView.isHidden = true
            webView.isHidden = false
            webView.goBack()
        } else {
            changeServer()
        }
    }

    @objc private func changeServer() {
        navigationController?.popToRootViewController(animated: true)
    }

    private func showError(_ text: String) {
        errorLabel.text = text
        webView.isHidden = true
        errorView.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: errorLabel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
        if ServerAddress(url.absoluteString)?.origin == serverOrigin {
            if action.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(action.request)
            } else {
                retryURL = url
                decisionHandler(.allow)
            }
            return
        }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated,
           ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
        } else if action.targetFrame?.isMainFrame == true {
            showError("此链接指向其他服务器。请在「服务器」中输入目标地址。")
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse {
            guard let url = http.url, ServerAddress(url.absoluteString)?.origin == serverOrigin else {
                decisionHandler(.cancel)
                showError("服务器地址已变更。请在「服务器」中输入目标地址。")
                return
            }
            if http.statusCode >= 400 {
                decisionHandler(.cancel)
                showError("服务器返回 HTTP \(http.statusCode)。")
                return
            }
        }
        decisionHandler(.allow)
    }

    private func handleFailure(_ error: Error) {
        let failure = error as NSError
        guard !(failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled) else { return }
        showError("网页加载失败。\n" + failure.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showError("网页已关闭，请重新加载。")
    }
}
