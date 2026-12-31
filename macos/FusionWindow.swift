import AppKit
import WebKit

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

@MainActor
final class FusionWindow: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private let startURL: URL
    private var window: NSWindow?
    private var webView: WKWebView?
    private var activeDownloads: [WKDownload] = []
    private lazy var browser = FusionBrowser(workspaceURL: startURL) { [weak self] in
        self?.showWorkspace()
    }
    private var browsing = false

    init(startURL: URL) {
        self.startURL = startURL
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        let macosFlag = WKUserScript(
            source: """
            window.__FUSION_MACOS__ = true;
            if (document.documentElement) document.documentElement.dataset.fusionMacos = '1';
            document.addEventListener('DOMContentLoaded', function() {
                if (document.documentElement) document.documentElement.dataset.fusionMacos = '1';
            });
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(macosFlag)
        contentController.add(WeakMessageHandler(target: self), name: "fusionWindow")
        config.userContentController = contentController

        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        webView = view

        let mainWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1240, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        mainWindow.title = "Fusion"
        mainWindow.titleVisibility = .hidden
        mainWindow.titlebarAppearsTransparent = true
        mainWindow.isMovableByWindowBackground = false
        mainWindow.minSize = NSSize(width: 520, height: 500)
        mainWindow.contentView = contentView(for: view)
        mainWindow.center()
        mainWindow.setFrameAutosaveName("Fusion 主窗口")
        window = mainWindow
        installMenu()
        mainWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        view.load(URLRequest(url: startURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    func applicationWillTerminate(_ notification: Notification) {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "fusionWindow")
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func contentView(for workspace: WKWebView) -> NSView {
        let container = NSView()
        let browserView = browser.view
        browserView.isHidden = true
        for pane in [workspace as NSView, browserView as NSView] {
            pane.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(pane)
            NSLayoutConstraint.activate([
                pane.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                pane.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                pane.topAnchor.constraint(equalTo: container.topAnchor),
                pane.bottomAnchor.constraint(equalTo: container.bottomAnchor)
            ])
        }
        return container
    }

    private func updatePaneVisibility() {
        webView?.isHidden = browsing
        browser.view.isHidden = !browsing
        if browsing {
            browser.focusAddress()
        } else {
            window?.makeFirstResponder(webView)
        }
    }

    @objc private func showWorkspace() {
        browsing = false
        updatePaneVisibility()
    }

    @objc private func showBrowser() {
        browsing = true
        updatePaneVisibility()
    }

    @objc private func newConversation() {
        showWorkspace()
        if let target = URL(string: "/conversations/new", relativeTo: startURL) {
            webView?.load(URLRequest(url: target))
        }
    }

    @objc private func openCommandPalette() {
        showWorkspace()
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('fusion:command-palette'));")
    }

    private var isEnglish: Bool = !(Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") ?? true)

    private func installMenu() {
        let en = isEnglish
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        appItem.submenu = NSMenu(title: "Fusion")
        appItem.submenu?.addItem(withTitle: en ? "Quit Fusion" : "退出 Fusion", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileItem = NSMenuItem()
        main.addItem(fileItem)
        let file = NSMenu(title: en ? "File" : "文件")
        fileItem.submenu = file
        file.addItem(withTitle: en ? "New Chat" : "新建对话", action: #selector(newConversation), keyEquivalent: "n").target = self

        let editItem = NSMenuItem()
        main.addItem(editItem)
        let edit = NSMenu(title: en ? "Edit" : "编辑")
        editItem.submenu = edit
        for (label, selector, key) in [
            (en ? "Undo" : "撤销", "undo:", "z"), (en ? "Cut" : "剪切", "cut:", "x"), (en ? "Copy" : "复制", "copy:", "c"),
            (en ? "Paste" : "粘贴", "paste:", "v"), (en ? "Select All" : "全选", "selectAll:", "a")
        ] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(selector), keyEquivalent: key)
        }

        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let view = NSMenu(title: en ? "View" : "查看")
        viewItem.submenu = view
        view.addItem(withTitle: en ? "Command Palette" : "命令面板", action: #selector(openCommandPalette), keyEquivalent: "p").target = self
        view.addItem(.separator())
        view.addItem(withTitle: en ? "Back" : "返回", action: #selector(goBack), keyEquivalent: "[").target = self
        view.addItem(withTitle: en ? "Forward" : "前进", action: #selector(goForward), keyEquivalent: "]").target = self
        view.addItem(withTitle: en ? "Reload" : "刷新", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(.separator())
        view.addItem(withTitle: en ? "Workspace" : "返回工作台", action: #selector(showWorkspace), keyEquivalent: "1").target = self
        view.addItem(withTitle: en ? "Built-in Browser" : "打开内置浏览器", action: #selector(showBrowser), keyEquivalent: "l").target = self
        view.addItem(withTitle: en ? "Open in System Browser" : "用系统浏览器打开", action: #selector(openInBrowser), keyEquivalent: "").target = self
        NSApp.mainMenu = main
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "fusionWindow", let payload = message.body as? [String: Any],
              let action = payload["action"] as? String else { return }
        switch action {
        case "drag":
            if let event = NSApp.currentEvent {
                window?.performDrag(with: event)
            }
        case "zoom":
            window?.performZoom(nil)
        case "appearance":
            let preference = payload["preference"] as? String ?? "system"
            if preference == "dark" {
                window?.appearance = NSAppearance(named: .darkAqua)
            } else if preference == "light" {
                window?.appearance = NSAppearance(named: .aqua)
            } else {
                window?.appearance = nil
            }
            if let hex = payload["background"] as? String, let color = Self.color(fromHex: hex) {
                window?.backgroundColor = color
            }
        case "locale":
            let nextEn = (payload["locale"] as? String) == "en"
            if nextEn != isEnglish {
                isEnglish = nextEn
                installMenu()
            }
        case "openExternal":
            if let raw = payload["url"] as? String, let url = URL(string: raw),
               ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                NSWorkspace.shared.open(url)
            }
        case "openFile":
            if let raw = payload["url"] as? String {
                openLocalFileURL(raw)
            }
        case "openBrowser":
            if let raw = payload["url"] as? String, let url = URL(string: raw) {
                showBrowser()
                browser.open(url)
            } else {
                showBrowser()
            }
        default:
            break
        }
    }

    private static func color(fromHex hex: String) -> NSColor? {
        let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else { return nil }
        let r = CGFloat((value >> 16) & 0xFF) / 255.0
        let g = CGFloat((value >> 8) & 0xFF) / 255.0
        let b = CGFloat(value & 0xFF) / 255.0
        return NSColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
    }

    @objc private func goBack() {
        if browsing { browser.goBack() } else { webView?.goBack() }
    }
    @objc private func goForward() {
        if browsing { browser.goForward() } else { webView?.goForward() }
    }
    @objc private func reload() {
        if browsing { browser.reload() }
        else { reloadWorkspace() }
    }
    private func reloadWorkspace() {
        if let webView, webView.url == nil { webView.load(URLRequest(url: startURL)) }
        else { webView?.reloadFromOrigin() }
    }
    @objc private func openInBrowser() {
        if browsing { browser.openInSystemBrowser() }
        else { NSWorkspace.shared.open(webView?.url ?? startURL) }
    }

    private func openLocalFileURL(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var pathStr: String
        if trimmed.hasPrefix("file://") {
            let withoutScheme = String(trimmed.dropFirst("file://".count))
            let beforeHash = withoutScheme.split(separator: "#", maxSplits: 1).first.map(String.init) ?? withoutScheme
            let beforeQuery = beforeHash.split(separator: "?", maxSplits: 1).first.map(String.init) ?? beforeHash
            pathStr = beforeQuery.removingPercentEncoding ?? beforeQuery
        } else {
            pathStr = trimmed
        }
        // Strip trailing :line or :line:col suffixes if present
        if let range = pathStr.range(of: #":\d+(?::\d+)?$"#, options: .regularExpression) {
            pathStr.removeSubrange(range)
        }
        guard pathStr.hasPrefix("/") else { return }
        let fileURL = URL(fileURLWithPath: pathStr)
        if FileManager.default.fileExists(atPath: fileURL.path) {
            NSWorkspace.shared.open(fileURL)
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            if ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                NSWorkspace.shared.open(url)
            } else if url.scheme?.lowercased() == "file" {
                openLocalFileURL(url.absoluteString)
            }
        }
        return nil
    }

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
        if local && navigationAction.shouldPerformDownload {
            decisionHandler(.download)
        } else if local && navigationAction.targetFrame != nil {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if local {
                webView.load(navigationAction.request)
            } else if url.scheme?.lowercased() == "file" {
                openLocalFileURL(url.absoluteString)
            } else if ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        if disposition.lowercased().contains("attachment") || !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
        activeDownloads.append(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
        activeDownloads.append(download)
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename.isEmpty ? "fusion-chat.md" : suggestedFilename
        panel.canCreateDirectories = true
        if let window {
            panel.beginSheetModal(for: window) { result in
                completionHandler(result == .OK ? panel.url : nil)
            }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.url : nil)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        activeDownloads.removeAll { $0 === download }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        activeDownloads.removeAll { $0 === download }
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
            if result == .alertFirstButtonReturn { self.reloadWorkspace() }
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

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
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
