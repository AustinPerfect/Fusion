import AppKit
import WebKit

@MainActor
final class FusionBrowser: NSObject, WKNavigationDelegate {
    let view = NSStackView()
    private let webView: WKWebView
    private let workspaceURL: URL
    private let onBackToWorkspace: (() -> Void)?
    private let address = NSTextField()
    private let status = NSTextField(labelWithString: "")
    private lazy var backToWorkspace: NSButton = {
        let button = NSButton(title: "返回工作台", target: self, action: #selector(returnToWorkspace))
        button.image = NSImage(systemSymbolName: "chevron.backward", accessibilityDescription: "返回工作台")
        button.imagePosition = .imageLeading
        button.bezelStyle = .texturedRounded
        button.toolTip = "返回工作台 (⌘1)"
        return button
    }()
    private lazy var previous = icon("chevron.left", "后退", #selector(goBack))
    private lazy var next = icon("chevron.right", "前进", #selector(goForward))
    private lazy var refresh = icon("arrow.clockwise", "刷新页面", #selector(reload))
    private lazy var external = icon("arrow.up.right.square", "用系统浏览器打开", #selector(openInSystemBrowser))

    init(workspaceURL: URL, onBackToWorkspace: (() -> Void)? = nil) {
        self.workspaceURL = workspaceURL
        self.onBackToWorkspace = onBackToWorkspace
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        setup()
    }

    private func setup() {
        address.placeholderString = "输入网址"
        address.setAccessibilityLabel("浏览器地址")
        address.controlSize = .regular
        address.target = self
        address.action = #selector(openAddress)
        address.cell?.isScrollable = true
        address.setContentHuggingPriority(.defaultLow, for: .horizontal)
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let bar = NSStackView(views: [backToWorkspace, previous, next, refresh, address, external])
        bar.alignment = .centerY
        bar.spacing = 7
        bar.edgeInsets = NSEdgeInsets(top: 10, left: 78, bottom: 8, right: 14)

        let rule = NSBox()
        rule.boxType = .separator
        status.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        status.textColor = .secondaryLabelColor
        status.lineBreakMode = .byTruncatingTail
        status.isHidden = true

        view.orientation = .vertical
        view.alignment = .centerX
        view.spacing = 0
        view.addArrangedSubview(bar)
        view.addArrangedSubview(rule)
        view.addArrangedSubview(webView)
        view.addArrangedSubview(status)
        NSLayoutConstraint.activate([bar, rule, webView, status].map { child in
            child.widthAnchor.constraint(equalTo: view.widthAnchor)
        })
        webView.setContentHuggingPriority(.defaultLow, for: .vertical)
        updateControls()
    }

    private func icon(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let button = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label) ?? NSImage(),
                              target: self, action: action)
        button.bezelStyle = .texturedRounded
        button.imagePosition = .imageOnly
        button.toolTip = label
        button.setAccessibilityLabel(label)
        return button
    }

    func focusAddress() {
        view.window?.makeFirstResponder(address)
        address.selectText(nil)
    }

    func open(_ url: URL) {
        guard permitted(url) else {
            showStatus("请输入有效的 HTTP 或 HTTPS 网址。")
            return
        }
        address.stringValue = url.absoluteString
        view.window?.makeFirstResponder(webView)
        webView.load(URLRequest(url: url))
    }

    @objc private func returnToWorkspace() { onBackToWorkspace?() }
    @objc func goBack() { webView.goBack() }
    @objc func goForward() { webView.goForward() }
    @objc func reload() { webView.reloadFromOrigin() }
    @objc func openInSystemBrowser() {
        if let url = webView.url, permitted(url) { NSWorkspace.shared.open(url) }
    }

    @objc private func openAddress() {
        let entered = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if entered.isEmpty { return }
        let value: String
        if entered.hasPrefix("//") { value = "https:" + entered }
        else if entered.contains("://") { value = entered }
        else {
            let parsedLocal = URLComponents(string: "http://" + entered)?.host?.lowercased()
            value = (["localhost", "127.0.0.1", "::1", "[::1]"].contains(parsedLocal) ? "http://" : "https://") + entered
        }
        guard let url = URL(string: value) else { showStatus("无法识别这个网址。"); return }
        open(url)
    }

    private func permitted(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host?.lowercased(), !host.isEmpty, url.user == nil, url.password == nil else { return false }
        // The authenticated workspace stays in its own web view.
        let loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
        return !(loopback && url.port == workspaceURL.port)
    }

    private func showStatus(_ text: String) {
        status.stringValue = text
        status.isHidden = text.isEmpty
    }

    private func updateControls() {
        previous.isEnabled = webView.canGoBack
        next.isEnabled = webView.canGoForward
        refresh.isEnabled = webView.url != nil
        external.isEnabled = webView.url != nil
        if let url = webView.url, address.currentEditor() == nil { address.stringValue = url.absoluteString }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame == false {
            let url = action.request.url
            decisionHandler(url.map { permitted($0) || $0.scheme == "about" } == true ? .allow : .cancel)
            return
        }
        guard let url = action.request.url, permitted(url) else {
            decisionHandler(.cancel)
            showStatus("这个地址无法在网页视图中打开。")
            return
        }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { webView.load(action.request) }
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        showStatus("正在加载网页…")
        updateControls()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        showStatus("")
        updateControls()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showNavigationError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showNavigationError(error)
    }

    private func showNavigationError(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        showStatus("暂时无法打开网页。 " + error.localizedDescription)
        updateControls()
    }
}
