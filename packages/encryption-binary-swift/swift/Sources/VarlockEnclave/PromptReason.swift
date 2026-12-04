import Foundation
import SessionScoping

/// Env vars that identify which AI agent launched the calling process.
/// Checked in order; the first match wins.
private let agentEnvMarkers: [(key: String, name: String)] = [
    ("CLAUDECODE", "Claude Code"),
    ("CLAUDE_CODE_SESSION_ID", "Claude Code"),
    ("CODEX_THREAD_ID", "Codex"),
    ("CLAUDE_SESSION_ID", "an AI agent"),
]

private let maxProjectNameLength = 40

/// Builds the reason shown in the Touch ID prompt, which macOS renders as
/// "Varlock is trying to <reason>." It stays a single short phrase on purpose:
/// the project folder name, plus the AI agent if one is detected.
///
/// Both come from the caller's environment, so any same-user process can fake
/// them. This is a hint to help the user notice an unexpected request, not a
/// verified identity.
func authPromptReason(forPid pid: pid_t?) -> String {
    guard let pid, let env = LiveProcessProvider().environment(for: pid) else {
        return SessionManager.defaultPromptReason
    }

    var reason = SessionManager.defaultPromptReason
    if let projectName = projectName(fromPwd: env["PWD"]) {
        reason = "decrypt secrets for \(projectName)"
    }

    let agent = agentEnvMarkers.first { marker in
        guard let value = env[marker.key] else { return false }
        return !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    if let agent {
        reason += " (requested by \(agent.name))"
    }
    return reason
}

private func projectName(fromPwd pwd: String?) -> String? {
    guard let pwd, pwd.hasPrefix("/") else { return nil }
    let normalized = (pwd as NSString).standardizingPath
    // The home dir or root says nothing useful about which project is asking
    if normalized == "/" || normalized == (NSHomeDirectory() as NSString).standardizingPath {
        return nil
    }
    let name = (normalized as NSString).lastPathComponent
        .filter { !$0.isNewline && $0 != "\t" }
    guard !name.isEmpty else { return nil }
    if name.count > maxProjectNameLength {
        return String(name.prefix(maxProjectNameLength - 1)) + "…"
    }
    return name
}
