import AppKit
import WebKit

@MainActor
final class FusionWindow: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private let startURL: URL
    private var window: NSWindow?
    private var webView: WKWebView?

    init(startURL: URL) {
        self.startURL = startURL
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let view = WKWebView(frame: .zero)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        webView = view

        let mainWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1160, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        mainWindow.title = "Fusion"
        mainWindow.minSize = NSSize(width: 440, height: 480)
        mainWindow.contentView = view
        mainWindow.center()
        mainWindow.setFrameAutosaveName("Fusion 主窗口")
        window = mainWindow
        installMenu()
        mainWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        view.load(URLRequest(url: startURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func installMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        appItem.submenu = NSMenu(title: "Fusion")
        appItem.submenu?.addItem(withTitle: "退出 Fusion", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let editItem = NSMenuItem()
        main.addItem(editItem)
        let edit = NSMenu(title: "编辑")
        editItem.submenu = edit
        for (label, selector, key) in [
            ("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
            ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")
        ] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(selector), keyEquivalent: key)
        }

        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let view = NSMenu(title: "查看")
        viewItem.submenu = view
        view.addItem(withTitle: "返回", action: #selector(goBack), keyEquivalent: "[").target = self
        view.addItem(withTitle: "前进", action: #selector(goForward), keyEquivalent: "]").target = self
        view.addItem(withTitle: "刷新", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(withTitle: "在浏览器中打开", action: #selector(openInBrowser), keyEquivalent: "").target = self
        NSApp.mainMenu = main
    }

    @objc private func goBack() { webView?.goBack() }
    @objc private func goForward() { webView?.goForward() }
    @objc private func reload() {
        if let webView, webView.url == nil { webView.load(URLRequest(url: startURL)) }
        else { webView?.reloadFromOrigin() }
    }
    @objc private func openInBrowser() { NSWorkspace.shared.open(webView?.url ?? startURL) }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let local = url.scheme == startURL.scheme && url.host == startURL.host && url.port == startURL.port
        if local && navigationAction.targetFrame != nil {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if local {
                webView.load(navigationAction.request)
            } else if navigationAction.navigationType == .linkActivated && ["http", "https"].contains(url.scheme ?? "") {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        guard (error as NSError).code != NSURLErrorCancelled, let window else { return }
        let alert = NSAlert()
        alert.messageText = "暂时无法打开 Fusion"
        alert.informativeText = "请确认本机 Fusion 服务已启动，然后重试。"
        alert.addButton(withTitle: "重试")
        alert.addButton(withTitle: "关闭")
        alert.beginSheetModal(for: window) { result in
            if result == .alertFirstButtonReturn { self.reload() }
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
}

@main
struct FusionDesktop {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)

        do {
            let delegate = FusionWindow(startURL: try startURL())
            app.delegate = delegate
            withExtendedLifetime(delegate) { app.run() }
        } catch {
            app.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .critical
            alert.messageText = "Fusion 无法启动"
            alert.informativeText = error.localizedDescription
            alert.addButton(withTitle: "退出")
            alert.runModal()
        }
    }

    private static func startURL() throws -> URL {
        if let argument = CommandLine.arguments.dropFirst().first, let url = loopbackURL(argument) {
            return url
        }
        guard let launcher = Bundle.main.url(forResource: "start-hub", withExtension: "sh") else {
            throw startupError("请从 Fusion 应用或项目的启动脚本打开。")
        }
        let process = Process()
        let output = Pipe()
        process.executableURL = launcher
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let message = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        process.waitUntilExit()
        guard process.terminationStatus == 0, let url = loopbackURL(message) else {
            throw startupError(message.isEmpty ? "Fusion Hub 无法启动。" : message)
        }
        return url
    }

    private static func loopbackURL(_ value: String) -> URL? {
        guard let url = URL(string: value), url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
              url.user == nil, url.password == nil else { return nil }
        return url
    }

    private static func startupError(_ message: String) -> NSError {
        NSError(domain: "Fusion", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
