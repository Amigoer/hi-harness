import Foundation

struct CollectorConfig: Decodable {
    let url: String
    let token: String
    let queuePath: String
    let agentId: String?
}
enum CollectorApp { static func validate(_ config: CollectorConfig) throws {} }

@main struct EventIndexUpgradeTest {
    @MainActor static func main() async throws {
        let resources = URL(fileURLWithPath: CommandLine.arguments[1])
        let directory = URL(fileURLWithPath: CommandLine.arguments[2])
        let runtime = BundledRuntime(resources: resources, directory: directory)
        var exited = false
        runtime.onUnexpectedExit = { exited = true }
        let started = ProcessInfo.processInfo.systemUptime
        let config = try await runtime.start(setup: true)
        let readySeconds = ProcessInfo.processInfo.systemUptime - started
        precondition(readySeconds < 90)
        func request(_ post: Bool) -> URLRequest {
            var request = URLRequest(url: URL(string: config.url + "/v1/conversations/storage-version")!)
            request.setValue("Bearer " + config.token, forHTTPHeaderField: "Authorization")
            request.timeoutInterval = 600
            if post {
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
                request.httpBody = Data("{\"version\":\"auto\"}".utf8)
            }
            return request
        }
        let (before, _) = try await URLSession.shared.data(for: request(false))
        let status = try JSONSerialization.jsonObject(with: before) as! [String: Any]
        precondition(status["eventQueueIndexesReady"] as? Bool == false)
        let upgradeStarted = ProcessInfo.processInfo.systemUptime
        let (bytes, response) = try await URLSession.shared.bytes(for: request(true))
        precondition((response as! HTTPURLResponse).statusCode == 200)
        var progress = 0
        var committed = false
        for try await line in bytes.lines {
            let frame = try JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
            if frame["kind"] as? String == "events" {
                progress += 1
                if progress == 1 { precondition(ProcessInfo.processInfo.systemUptime - upgradeStarted < 10) }
                _ = DesktopLanguage.startupEventIndexes(completed: frame["completed"] as! Int, total: frame["total"] as! Int)
            }
            if frame["phase"] as? String == "committed" { committed = true }
            precondition(frame["phase"] as? String != "failed")
        }
        let upgradeSeconds = ProcessInfo.processInfo.systemUptime - upgradeStarted
        precondition(upgradeSeconds >= 91 && committed && progress >= 3 && !exited)
        let (after, _) = try await URLSession.shared.data(for: request(false))
        let finalStatus = try JSONSerialization.jsonObject(with: after) as! [String: Any]
        precondition(finalStatus["eventQueueIndexesReady"] as? Bool == true)
        try await runtime.stop()
        print("native event upgrade passed: ready=\(readySeconds)s upgrade=\(upgradeSeconds)s progress=\(progress) no startup timeout")
    }
}
