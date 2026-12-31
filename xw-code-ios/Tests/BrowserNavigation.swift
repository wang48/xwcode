// Simulator-only integration test. In a disposable copy of the iOS project,
// use this as XWCode/AppDelegate.swift, build Debug and simctl launch --console-pty.
#if targetEnvironment(simulator)
import Network
import UIKit
import WebKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let browser = BrowserViewController()
    private var web: WKWebView { browser.view.subviews.compactMap { $0 as? WKWebView }.first! }
    private var saved: String? { UserDefaults.standard.string(forKey: "serverOrigin") }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        browser.startWithPicker = true
        window = UIWindow(windowScene: scene as! UIWindowScene)
        window?.rootViewController = browser
        window?.makeKeyAndVisible()
        Task { @MainActor in
            do {
                try await verifyNavigation()
                print("PASS WKWebView server persistence, retry and draft guard")
                exit(0)
            } catch { fatalError("Navigation test failed: \(error)") }
        }
    }

    private func wait(_ message: String, until ready: () -> Bool) async throws {
        for _ in 0..<250 {
            if ready() { return }
            try await Task.sleep(nanoseconds: 40_000_000)
        }
        fatalError("Timed out waiting for \(message)")
    }

    private func verifyNavigation() async throws {
        let original = saved
        defer { UserDefaults.standard.set(original, forKey: "serverOrigin") }
        let previous = "https://working.example"
        UserDefaults.standard.set(previous, forKey: "serverOrigin")
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        var request: NWConnection?
        var requestLine = ""
        listener.newConnectionHandler = { connection in
            connection.start(queue: .main)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in
                requestLine = String(decoding: data ?? Data(), as: UTF8.self).components(separatedBy: "\r\n")[0]
                request = connection
            }
        }
        listener.start(queue: .main)
        defer { listener.cancel() }
        try await wait("picker") { listener.port != nil && web.url?.isFileURL == true && !web.isLoading }
        let origin = "http://127.0.0.1:\(listener.port!.rawValue)"
        let picker = web
        _ = try await picker.evaluateJavaScript("location.assign('xwcode://connect?url=' + encodeURIComponent('\(origin)/?pair=test'))")
        try await wait("first request") { request != nil }
        precondition(saved == previous, "must not commit while loading")
        func respond(_ status: String) {
            let connection = request!
            request = nil
            let body = "<html><body>test</body></html>"
            let reply = "HTTP/1.1 \(status)\r\nContent-Type: text/html\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
            connection.send(content: Data(reply.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
        respond("503 Unavailable")
        try await wait("error picker") { web !== picker && web.url?.isFileURL == true && !web.isLoading }
        precondition(saved == previous, "failed server must not become the next launch target")
        let failedAddress = try await web.evaluateJavaScript("document.querySelector('#login-server').value") as? String
        precondition(failedAddress == origin, "show the failed origin without pairing data, not the saved server")
        _ = try await web.evaluateJavaScript("document.querySelector('[data-testid=login-submit]').click()")
        try await wait("retry") { request != nil }
        precondition(requestLine.hasPrefix("GET /?pair=test "), "retry must retain the original pairing request")
        precondition(saved == previous)
        respond("200 OK")
        try await wait("only the successful origin, without pairing arguments") { saved == origin }
        let remote = web
        let remoteURL = remote.url
        var externalLinks: [URL] = []
        var externalResult: ((Bool) -> Void)?
        browser.openExternalURL = { url, completion in
            externalLinks.append(url)
            externalResult = completion
        }
        _ = try await remote.evaluateJavaScript("""
            window.xwNativePendingDrafts = true;
            const draft = document.createElement('textarea');
            draft.id = 'test-draft'; draft.value = 'keep this draft'; document.body.append(draft);
            const link = document.createElement('a');
            link.id = 'test-link'; link.target = '_blank'; link.href = '/help'; document.body.append(link);
            link.click();
            """)
        try await wait("same-origin link in the external browser") { externalLinks.count == 1 || request != nil }
        precondition(web === remote && remote.url == remoteURL && request == nil,
                     "a same-origin new-window link must not replace the live chat")
        precondition(externalLinks.map(\.absoluteString) == [origin + "/help"])
        let draft = try await remote.evaluateJavaScript("document.querySelector('#test-draft').value") as? String
        precondition(draft == "keep this draft", "opening a link must preserve the unsent draft")
        externalResult?(true)
        _ = try await remote.evaluateJavaScript("document.querySelector('#test-link').href='https://docs.example/guide'; document.querySelector('#test-link').click()")
        try await wait("external link") { externalLinks.count == 2 }
        externalResult?(false)
        try await wait("failed external open") { browser.presentedViewController is UIAlertController }
        precondition(web === remote && remote.url == remoteURL,
                     "an unavailable external browser must leave the chat recoverable")
        browser.dismiss(animated: false)
        try await wait("dismiss failed external open") { browser.presentedViewController == nil }
        _ = try await remote.evaluateJavaScript("document.querySelector('#test-link').click()")
        try await wait("pending external open") { externalLinks.count == 3 }
        let staleExternalResult = externalResult
        _ = try await remote.evaluateJavaScript("window.xwNativePendingDrafts = true; location.assign('xwcode://servers')")
        try await wait("discard confirmation") { browser.presentedViewController is UIAlertController }
        browser.dismiss(animated: false)
        try await wait("cancel") { browser.presentedViewController == nil }
        precondition(web === remote)
        _ = try await remote.evaluateJavaScript("delete window.xwNativePendingDrafts")
        browser.showServers()
        try await wait("shortcut on older page") { browser.presentedViewController is UIAlertController }
        browser.dismiss(animated: false)
        try await wait("cancel shortcut") { browser.presentedViewController == nil }
        precondition(web === remote)
        _ = try await remote.evaluateJavaScript("window.xwNativePendingDrafts = false")
        browser.showServers()
        try await wait("clean shortcut") { web !== remote && web.url?.isFileURL == true }
        staleExternalResult?(false)
        precondition(browser.presentedViewController == nil,
                     "a late external-open result must not affect a replacement page")
        precondition(saved == origin)
    }
}
#endif
