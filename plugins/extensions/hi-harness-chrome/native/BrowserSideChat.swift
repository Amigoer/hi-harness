import AppKit
import UniformTypeIdentifiers

@MainActor func browserSideChatActions(_: CollectorConfig) -> DesktopChannelAction {
    { host, action, _ in
        if action == "openExtensions" {
            let workspace = NSWorkspace.shared
            let supported = ["com.google.Chrome", "com.citrolabs.ego.lite"]
            let preferred = workspace.urlForApplication(toOpen: URL(string: "https://localhost")!)
            let preferredId = preferred.flatMap { Bundle(url: $0)?.bundleIdentifier }
            let browser = preferredId.map(supported.contains) == true
                ? preferred
                : supported.lazy.compactMap { workspace.urlForApplication(withBundleIdentifier: $0) }.first
            let url = URL(string: "chrome://extensions/")!
            if let browser {
                do {
                    _ = try await workspace.open([url], withApplicationAt: browser, configuration: .init())
                    return "opened"
                } catch {
                    // Some browser builds do not accept internal URLs from another app.
                }
            }
            NSPasteboard.general.clearContents()
            guard NSPasteboard.general.setString("chrome://extensions", forType: .string) else {
                throw BridgeError(code: "clipboard_failed")
            }
            return "copied"
        }
        let archive = Bundle.main.url(forResource: "hi-harness-chrome", withExtension: "zip")
        if action == "hasExtensionArchive" { return archive != nil }
        guard action == "saveExtensionArchive" else { throw BridgeError(code: "unsupported") }
        guard let archive, let window = NSApp.keyWindow else { throw BridgeError(code: "unavailable") }
        let revision = host.identity.revision
        let panel = NSSavePanel()
        panel.nameFieldStringValue = archive.lastPathComponent
        panel.allowedContentTypes = [.zip]
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard await panel.beginSheetModal(for: window) == .OK, let destination = panel.url else { return NSNull() }
        guard host.identity.revision == revision else { throw BridgeError(code: "identity_changed") }
        try Data(contentsOf: archive).write(to: destination, options: .atomic)
        NSWorkspace.shared.activateFileViewerSelecting([destination])
        return NSNull()
    }
}
