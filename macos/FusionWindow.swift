import AppKit
import WebKit

@MainActor
final class FusionWindow: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let startURL: URL
    private var window: NSWindow?
    private var webView: WKWebView?
    private var activeDownloads: [WKDownload] = []
    private lazy var browser = FusionBrowser(workspaceURL: startURL)
    private lazy var panes = NSSegmentedControl(labels: ["工作台", "浏览器"], trackingMode: .selectOne,
                                                target: self, action: #selector(selectPane))
    private var browsing = false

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
        mainWindow.contentView = contentView(for: view)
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

    private func contentView(for workspace: WKWebView) -> NSView {
        panes.selectedSegment = 0
        panes.setAccessibilityLabel("Fusion 视图")
        let header = NSStackView(views: [panes])
        header.alignment = .centerY
        header.edgeInsets = NSEdgeInsets(top: 6, left: 13, bottom: 6, right: 13)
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
        let separator = NSBox()
        separator.boxType = .separator
        let stack = NSStackView(views: [header, separator, container])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 0
        NSLayoutConstraint.activate([header, separator, container].map { child in
            child.widthAnchor.constraint(equalTo: stack.widthAnchor)
        })
        container.setContentHuggingPriority(.defaultLow, for: .vertical)
        return stack
    }

    @objc private func selectPane() {
        browsing = panes.selectedSegment == 1
        webView?.isHidden = browsing
        browser.view.isHidden = !browsing
        if browsing { browser.focusAddress() }
        else { window?.makeFirstResponder(webView) }
    }

    @objc private func showWorkspace() {
        panes.selectedSegment = 0
        selectPane()
    }

    @objc private func showBrowser() {
        panes.selectedSegment = 1
        selectPane()
    }

    @objc private func newConversation() {
        showWorkspace()
        if let target = URL(string: "/conversations/new", relativeTo: startURL) {
            webView?.load(URLRequest(url: target))
        }
    }

    private func installMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        appItem.submenu = NSMenu(title: "Fusion")
        appItem.submenu?.addItem(withTitle: "退出 Fusion", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileItem = NSMenuItem()
        main.addItem(fileItem)
        let file = NSMenu(title: "文件")
        fileItem.submenu = file
        file.addItem(withTitle: "新建对话", action: #selector(newConversation), keyEquivalent: "n").target = self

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
        view.addItem(.separator())
        view.addItem(withTitle: "显示工作台", action: #selector(showWorkspace), keyEquivalent: "1").target = self
        view.addItem(withTitle: "打开浏览器地址栏", action: #selector(showBrowser), keyEquivalent: "l").target = self
        view.addItem(withTitle: "用系统浏览器打开", action: #selector(openInBrowser), keyEquivalent: "").target = self
        NSApp.mainMenu = main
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
            } else if navigationAction.navigationType == .linkActivated && ["http", "https"].contains(url.scheme ?? "") {
                showBrowser()
                browser.open(url)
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
