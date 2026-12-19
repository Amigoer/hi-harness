import Combine
import Foundation

// A draft and its unresolved submission belong to one authenticated identity.
// Notification availability and panel visibility do not affect chat.
@MainActor final class CompanionChat: ObservableObject {
    @Published var draft = "" {
        didSet { if oldValue != draft { error = nil } }
    }
    @Published private(set) var error: CompanionSendError?
    @Published private(set) var sending = false
    @Published private var identity: String?
    private let accounts: DesktopAccounts?
    private var sendTask: Task<Void, Never>?
    private var unconfirmed: (text: String, id: String)?

    init(accounts: DesktopAccounts?) { self.accounts = accounts }

    var canEdit: Bool { identity != nil && identity == accounts?.identity.revision && !sending }
    var canSend: Bool { canEdit && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func bind() {
        guard identity != accounts?.identity.revision else { return }
        reset()
        identity = accounts?.identity.revision
    }

    func reset() {
        sendTask?.cancel()
        sendTask = nil
        identity = nil
        draft = ""
        error = nil
        unconfirmed = nil
        sending = false
    }

    func send() {
        guard canSend, let accounts, let identity else { return }
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let retry = unconfirmed?.text == text ? unconfirmed : nil
        let messageID = retry?.id ?? UUID().uuidString
        sending = true
        error = nil
        sendTask = Task { [weak self] in
            guard let self, !Task.isCancelled, accounts.identity.revision == identity else { return }
            defer {
                if !Task.isCancelled {
                    self.sending = false
                    self.sendTask = nil
                }
            }
            var submitted = false
            do {
                let main = try await accounts.request("/v1/chat/conversations/main", timeout: 10) as? [String: Any]
                guard !Task.isCancelled, accounts.identity.revision == identity else { return }
                guard let id = main?["conversationId"] as? String,
                      id.range(of: #"^[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil else {
                    throw BridgeError(code: "invalid_request")
                }
                submitted = true
                let receipt = try await accounts.request("/v1/chat/conversations/\(id)/messages?response=receipt",
                    post: true, body: ["text": text, "clientMessageId": messageID], timeout: 15) as? [String: Any]
                guard !Task.isCancelled, accounts.identity.revision == identity else { return }
                guard let message = receipt?["messageId"] as? String, !message.isEmpty else {
                    throw BridgeError(code: "unknown_outcome")
                }
                self.unconfirmed = nil
                self.draft = ""
            } catch {
                guard !Task.isCancelled, accounts.identity.revision == identity else { return }
                // A failed lookup on retry cannot settle the original POST.
                let failure = retry != nil ? CompanionSendError.unconfirmed :
                    CompanionSendError(submitted: submitted, code: (error as? BridgeError)?.code)
                if failure == .unconfirmed { self.unconfirmed = (text, messageID) }
                self.error = failure
            }
        }
    }
}

enum CompanionSendError {
    case notSent, rejected, unconfirmed

    init(submitted: Bool, code: String?) {
        if !submitted { self = .notSent }
        else if let code, ["invalid_request", "forbidden", "too_large", "gateway_http_400",
                            "gateway_http_403", "gateway_http_413"].contains(code) { self = .rejected }
        else { self = .unconfirmed }
    }

    var message: String {
        switch self {
        case .notSent: return DesktopLanguage.text("未能连接主聊，请重试。", "Couldn’t open Main Chat. Try again.")
        case .rejected: return DesktopLanguage.text("消息被拒绝，请检查内容或权限。", "Message rejected. Check content or permissions.")
        case .unconfirmed: return DesktopLanguage.text("未确认是否已发送，请到主聊核对。", "Send unconfirmed. Check Main Chat.")
        }
    }
}
