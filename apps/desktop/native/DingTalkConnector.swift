import CryptoKit
import Foundation

@MainActor final class DingTalkConnector {
    private let directory: URL
    private let environment: [String: String]
    enum Action: String {
        case cancel = "dingtalkCancel", status = "dingtalkStatus", connect = "dingtalkConnect", addAccount = "dingtalkAddAccount", signOut = "dingtalkSignOut", refreshAccount = "dingtalkRefreshAccount"
    }

    enum Phase: String {
        case checkingCLI, downloading, installing, checkingLogin, signingOut, authorizing, verifyingLogin
    }

    struct Progress {
        let phase: Phase
        let startedAt = Date()
        let limit: Int?
        var percent: Int?

        var payload: [String: Any] {
            var info: [String: Any] = ["phase": phase.rawValue, "startedAt": startedAt.timeIntervalSince1970 * 1000]
            if let percent { info["percent"] = percent }
            if let limit { info["limit"] = limit }
            return info
        }
    }

    struct Profile: Decodable {
        let corpId: String
        let userId: String
        let corpName: String?
        let userName: String?
        let status: String
        let refreshExpAt: String?
        var authorizationExpiry: Date? {
            guard let refreshExpAt else { return nil }
            return try? Date(refreshExpAt, strategy: .iso8601)
        }
        var authorizationExpired: Bool {
            authorizationExpiry.map { $0 <= Date() } ?? (status == "expired")
        }
        var id: String { corpId + ":" + userId }
        var payload: [String: Any] {
            var info: [String: Any] = ["id": id, "userId": userId, "organizationId": corpId, "authorizationExpired": authorizationExpired]
            if let expiry = authorizationExpiry { info["authorizationExpiresAt"] = expiry.timeIntervalSince1970 * 1000 }
            for (key, value) in [("organizationName", corpName), ("accountName", userName)] {
                if let name = value?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { info[key] = name }
            }
            return info
        }
    }

    struct LoginStatus {
        var accounts: [Profile] = []
        var cliName: String?
        var cliVersion: String?
        var authenticated: Bool { accounts.contains { !$0.authorizationExpired } }
        var payload: [String: Any] {
            var info: [String: Any] = ["authenticated": authenticated, "accounts": accounts.map { $0.payload }]
            info["cliName"] = cliName
            info["cliVersion"] = cliVersion
            return info
        }
    }

    private struct Attempt {
        let id: String
        let action: Action
        let task: Task<LoginStatus, Error>
        var progress: Progress
        var report: (Progress, String?) -> Void
        var cancelId: String? {
            (action == .connect || action == .addAccount || action == .refreshAccount) && progress.phase != .verifyingLogin ? id : nil
        }
    }

    private static let loginTimeout = 360
    private static let downloadTimeout = 300
    private static let statusTimeout = 40
    private var connections: [URL: Attempt] = [:]
    private var installProgress = Progress(phase: .downloading, limit: downloadTimeout)
    private var installation: Task<String, Error>?
    private var installGeneration = UUID()
    private var installWaiters: [URL: CheckedContinuation<String, Error>] = [:]

    init(directory: URL, environment: [String: String]) {
        self.directory = directory
        self.environment = environment
    }

    func session(tenant: String, account: String, agent: String) throws -> URL {
        let key = try JSONEncoder().encode([tenant, account, agent])
        let digest = SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("accounts/" + digest)
    }

    private var managedCLI: URL { directory.appendingPathComponent("bin/dws") }

    private func installedCLI() -> String? {
        let paths = [managedCLI.path, FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin/dws").path]
            + (environment["PATH"] ?? "").split(separator: ":").filter { $0.hasPrefix("/") }.map { String($0) + "/dws" }
        return paths.first(where: FileManager.default.isExecutableFile(atPath:))
    }

    func perform(_ action: Action, session: URL, profile: String?, cancelId: String?, onProgress: @escaping (Progress, String?) -> Void, setConnected: @escaping @MainActor (Bool) async throws -> Void, isCurrent: @escaping @MainActor () -> Bool) async throws -> LoginStatus {
        if action == .cancel {
            if let cancelId, let pending = connections[session], pending.cancelId == cancelId {
                pending.task.cancel()
                if let waiter = installWaiters.removeValue(forKey: session) {
                    waiter.resume(throwing: CancellationError())
                    if installWaiters.isEmpty {
                        installGeneration = UUID()
                        installation?.cancel()
                        installation = nil
                    }
                }
            }
            return LoginStatus()
        }
        if let pending = connections[session] {
            guard action == .status else { throw BridgeError(code: "conflict") }
            connections[session]?.report = onProgress
            onProgress(pending.progress, pending.cancelId)
            return try await pending.task.value
        }
        var env = environment
        env["DWS_CONFIG_DIR"] = session.appendingPathComponent("config").path
        env["DWS_KEYCHAIN_DIR"] = session.appendingPathComponent("credentials").path
        func snapshot() async throws -> LoginStatus {
            guard let cli = installedCLI() else { return LoginStatus() }
            guard FileManager.default.fileExists(atPath: session.path) else {
                return await Self.withCLI(LoginStatus(), cli, env)
            }
            return try await Self.loginStatus(cli, env)
        }
        if action == .status {
            let status = try await snapshot()
            if let pending = connections[session] { return try await pending.task.value }
            if status.authenticated { try await setConnected(true) }
            return status
        }
        let task = Task {
            do {
                let cli: String
                if let existing = installedCLI() { cli = existing }
                else { cli = try await install(for: session) }
                try Task.checkCancellation()
                guard isCurrent() else { throw BridgeError(code: "identity_changed") }
                try FileManager.default.createDirectory(at: session, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                update(Progress(phase: .checkingLogin, limit: Self.statusTimeout), for: session)
                let status = try await Self.loginStatus(cli, env)
                try Task.checkCancellation()
                if action == .connect && status.authenticated {
                    update(Progress(phase: .verifyingLogin, limit: Self.statusTimeout), for: session)
                    try await setConnected(true)
                    return status
                }
                try Task.checkCancellation()
                guard isCurrent() else { throw BridgeError(code: "identity_changed") }
                if action == .signOut {
                    guard let profile, status.accounts.contains(where: { $0.id == profile }) else { throw BridgeError(code: "dingtalk_logout_failed") }
                    update(Progress(phase: .signingOut, limit: Self.statusTimeout), for: session)
                    // DWS 不指定 profile 会退出全部账号，必须传入刚核对的组织与用户组合。
                    let logout = try await BundledRuntime.command(cli, ["auth", "logout", "--profile=" + profile], env: env, mergeError: false, timeoutSeconds: Self.statusTimeout)
                    guard !logout.timedOut, logout.code == 0 else { throw BridgeError(code: "dingtalk_logout_failed") }
                    let after = try await Self.loginStatus(cli, env)
                    guard !after.accounts.contains(where: { $0.id == profile }) else { throw BridgeError(code: "dingtalk_logout_failed") }
                    try await setConnected(after.authenticated)
                    return after
                }
                var loginArguments = ["auth", "login"]
                if action == .refreshAccount {
                    guard let profile, status.accounts.contains(where: { $0.id == profile }) else {
                        throw BridgeError(code: "dingtalk_refresh_failed")
                    }
                    loginArguments += ["--profile=" + profile, "--format", "json"]
                }
                update(Progress(phase: .authorizing, limit: Self.loginTimeout), for: session)
                let login = try await BundledRuntime.command(cli, loginArguments, env: env, mergeError: false, cancellable: true, timeoutSeconds: Self.loginTimeout)
                if login.timedOut { throw BridgeError(code: "dingtalk_login_timeout") }
                guard login.code == 0 else { throw BridgeError(code: action == .refreshAccount ? "dingtalk_refresh_failed" : "dingtalk_login_failed") }
                update(Progress(phase: .verifyingLogin, limit: Self.statusTimeout), for: session)
                if action == .refreshAccount {
                    // 未过期的旧授权仍可用，需核对本次浏览器授权实际返回的组织和用户。
                    struct Receipt: Decodable { let success: Bool; let corp_id: String; let user_id: String }
                    guard let receipt = try? JSONDecoder().decode(Receipt.self, from: Data(login.output.utf8)),
                          receipt.success, receipt.corp_id + ":" + receipt.user_id == profile else {
                        throw BridgeError(code: "dingtalk_refresh_failed")
                    }
                }
                let result = try await Self.loginStatus(cli, env)
                if action == .refreshAccount && !result.accounts.contains(where: { $0.id == profile && !$0.authorizationExpired }) {
                    throw BridgeError(code: "dingtalk_refresh_failed")
                }
                guard result.authenticated else { throw BridgeError(code: "dingtalk_login_failed") }
                try await setConnected(true)
                return result
            } catch {
                guard Task.isCancelled else { throw error }
                // 授权回调可能先于取消完成，重新读取真实账号列表，保留已有授权。
                return try await Task { @MainActor in
                    guard isCurrent() else { throw BridgeError(code: "identity_changed") }
                    let actual = try await snapshot()
                    if actual.authenticated { try await setConnected(true) }
                    return actual
                }.value
            }
        }
        let progress = Progress(phase: .checkingCLI, limit: nil)
        connections[session] = Attempt(id: UUID().uuidString, action: action, task: task, progress: progress, report: onProgress)
        onProgress(progress, connections[session]?.cancelId)
        defer { connections.removeValue(forKey: session) }
        return try await task.value
    }

    private static func loginStatus(_ cli: String, _ env: [String: String]) async throws -> LoginStatus {
        struct ProfileList: Decodable { let success: Bool; let profiles: [Profile] }
        let result = try await BundledRuntime.command(cli, ["profile", "list", "--format", "json"], env: env, mergeError: false, cancellable: true, timeoutSeconds: statusTimeout)
        if result.timedOut { throw BridgeError(code: "dingtalk_status_timeout") }
        guard result.code == 0, let list = try? JSONDecoder().decode(ProfileList.self, from: Data(result.output.utf8)), list.success else {
            throw BridgeError(code: "dingtalk_status_failed")
        }
        return await withCLI(LoginStatus(accounts: list.profiles.filter { $0.status == "active" || $0.status == "expired" }), cli, env)
    }

    private static func withCLI(_ status: LoginStatus, _ cli: String, _ env: [String: String]) async -> LoginStatus {
        struct Version: Decodable { let version: String }
        var info = status
        info.cliName = URL(fileURLWithPath: cli).lastPathComponent
        // 版本探测失败只影响详情展示，账号连接状态仍以登录结果为准。
        if let result = try? await BundledRuntime.command(cli, ["version", "--format", "json"], env: env, mergeError: false, cancellable: true, timeoutSeconds: 5),
           result.code == 0, !result.timedOut,
           let version = try? JSONDecoder().decode(Version.self, from: Data(result.output.utf8)).version,
           !version.isEmpty {
            info.cliVersion = version
        }
        return info
    }

    private func update(_ progress: Progress, for session: URL) {
        connections[session]?.progress = progress
        if let pending = connections[session] { pending.report(progress, pending.cancelId) }
    }

    private func updateInstall(_ generation: UUID, percent: Int? = nil) {
        guard generation == installGeneration, installProgress.phase == .downloading else { return }
        if let percent {
            guard percent > (installProgress.percent ?? -1) else { return }
            installProgress.percent = percent
        } else {
            installProgress = Progress(phase: .installing, limit: nil)
        }
        for session in installWaiters.keys { update(installProgress, for: session) }
    }

    // URLSession 在串行委托队列调用这些方法；归档须在临时下载文件回收前移入安装目录。
    private final class ArchiveDownload: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
        let target: URL
        let report: @Sendable (Int) -> Void
        let completion: CheckedContinuation<Void, Error>
        var moveResult: Result<Void, Error>?
        var lastPercent = -1

        init(target: URL, report: @escaping @Sendable (Int) -> Void, completion: CheckedContinuation<Void, Error>) {
            self.target = target
            self.report = report
            self.completion = completion
        }

        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
            guard totalBytesExpectedToWrite > 0 else { return }
            let percent = Int(min(1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)) * 100)
            if percent > lastPercent {
                lastPercent = percent
                report(percent)
            }
        }

        func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
            moveResult = Result {
                guard (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 else { throw BridgeError(code: "dingtalk_install_failed") }
                try FileManager.default.moveItem(at: location, to: target)
            }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if let error { completion.resume(throwing: error) }
            else { completion.resume(with: moveResult ?? .failure(BridgeError(code: "dingtalk_install_failed"))) }
        }
    }

    private func install(for session: URL) async throws -> String {
        try Task.checkCancellation()
        if installation == nil {
            installProgress = Progress(phase: .downloading, limit: Self.downloadTimeout)
            beginInstall()
        }
        update(installProgress, for: session)
        return try await withCheckedThrowingContinuation { continuation in
            installWaiters.updateValue(continuation, forKey: session)
        }
    }

    private func beginInstall() {
        let generation = UUID()
        installGeneration = generation
        let target = managedCLI, env = environment, downloadTimeout = Self.downloadTimeout
        let task = Task.detached(priority: .utility) {
            do {
                #if arch(arm64)
                let arch = "arm64", checksum = "f517d980bdaf18bfc8b1ae92707419d8ddcbb876b4565bbf7ef235d7db79a0fb"
                #else
                let arch = "amd64", checksum = "92e49a50147d2295c129962db709ed906b88294d5975b963203eb5f72fd78c75"
                #endif
                let source = URL(string: "https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/download/v1.0.68/dws-darwin-\(arch).tar.gz")!
                let files = FileManager.default
                let staging = target.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
                try files.createDirectory(at: staging, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                defer { try? files.removeItem(at: staging) }
                let configuration = URLSessionConfiguration.ephemeral
                configuration.timeoutIntervalForResource = TimeInterval(downloadTimeout)
                let downloader = URLSession(configuration: configuration)
                defer { downloader.finishTasksAndInvalidate() }
                let archive = staging.appendingPathComponent("dws.tar.gz")
                try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { completion in
                        let download = downloader.downloadTask(with: source)
                        download.delegate = ArchiveDownload(target: archive, report: { percent in
                            Task { await self.updateInstall(generation, percent: percent) }
                        }, completion: completion)
                        download.resume()
                        if Task.isCancelled { download.cancel() }
                    }
                } onCancel: { downloader.getAllTasks { $0.forEach { $0.cancel() } } }
                try Task.checkCancellation()
                await self.updateInstall(generation)
                guard SHA256.hash(data: try Data(contentsOf: archive, options: .mappedIfSafe)).map({ String(format: "%02x", $0) }).joined() == checksum else {
                    throw BridgeError(code: "dingtalk_install_failed")
                }
                let extract = try await BundledRuntime.command("/usr/bin/tar", ["-xzf", archive.path, "-C", staging.path, "./dws"], env: env, cancellable: true)
                try Task.checkCancellation()
                guard extract.code == 0 else { throw BridgeError(code: "dingtalk_install_failed") }
                try files.moveItem(at: staging.appendingPathComponent("dws"), to: target)
                return target.path
            } catch let error as URLError where error.code == .timedOut {
                throw BridgeError(code: "dingtalk_download_timeout")
            } catch { throw BridgeError(code: "dingtalk_install_failed") }
        }
        installation = task
        Task {
            let result = await task.result
            guard generation == installGeneration else { return }
            installation = nil
            let waiters = installWaiters
            installWaiters.removeAll()
            for waiter in waiters.values { waiter.resume(with: result) }
        }
    }
}
