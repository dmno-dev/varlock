import Foundation
import LocalAuthentication
import AppKit

/// Manages biometric authentication sessions for the daemon, scoped per-session.
///
/// Each terminal or parent application must independently authenticate via
/// Touch ID. This prevents rogue processes from piggybacking on an existing
/// session. Sessions are identified by TTY device (for terminal processes)
/// or by a stable ancestor PID (for GUI-spawned processes like VSCode extensions).
///
/// Cached contexts expire after `sessionIdleTimeout` with no gated use; each use
/// extends the session. Gated actions like keychain reads only check that an
/// authenticated context exists, so the daemon must track the expiry itself.
/// macOS may additionally re-prompt for Secure Enclave key operations on its
/// own schedule, which the daemon does not control. This manager also handles
/// explicit invalidation (lock command) and system events (sleep, screen lock).
final class SessionManager {
    /// How long a session stays unlocked with no gated use before re-prompting
    /// (seconds). Each successful use resets the clock.
    static let sessionIdleTimeout: TimeInterval = 300 // 5 minutes

    /// Passed to macOS via `touchIDAuthenticationAllowableReuseDuration`.
    static let biometricReuseDuration: TimeInterval = 300 // 5 minutes (macOS max)

    /// Max time to wait for evaluatePolicy (biometric prompt) before giving up.
    /// Prevents the daemon from hanging forever if the prompt is dismissed oddly
    /// or the Secure Enclave stops responding.
    static let biometricTimeoutSeconds: TimeInterval = 60

    /// Prompt reason used when there is no caller-specific hint
    static let defaultPromptReason = "decrypt your secrets"

    /// How long the daemon stays alive with no connections at all
    static let daemonInactivityTimeout: TimeInterval = 1800 // 30 minutes

    private struct CachedContext {
        let context: LAContext
        var lastUsedAt: Date

        var isExpired: Bool {
            Date().timeIntervalSince(lastUsedAt) >= SessionManager.sessionIdleTimeout
        }
    }

    /// Per-session cached LAContext, with the time it was last used
    private var contexts: [String: CachedContext] = [:]
    private let queue = DispatchQueue(label: "dev.varlock.session")

    /// Called when the daemon should shut down due to inactivity
    var onDaemonTimeout: (() -> Void)?

    /// Called (on the session queue) when idle sessions expire, so the menu bar
    /// icon can update without waiting for the next request
    var onSessionsExpired: (() -> Void)?

    private var daemonTimer: DispatchSourceTimer?
    private var expiryTimer: DispatchSourceTimer?

    init() {
        setupSystemNotifications()
        resetDaemonTimer()
    }

    deinit {
        daemonTimer?.cancel()
        expiryTimer?.cancel()
    }

    // MARK: - Public API

    /// Get or create an authenticated LAContext for the given session.
    /// On first call per session, triggers Touch ID. Subsequent calls within
    /// `sessionIdleTimeout` of the previous one return the cached context
    /// without re-prompting, and extend the session.
    ///
    /// `reason` is shown in the prompt ("Varlock is trying to <reason>") and is
    /// only evaluated when a prompt is actually needed.
    ///
    /// Processes with no identifiable session always require fresh authentication.
    func getAuthenticatedContext(
        sessionId: String?,
        reason: @autoclosure () -> String = SessionManager.defaultPromptReason
    ) throws -> LAContext {
        return try queue.sync {
            // Check for cached context from a previous auth in this session
            if let key = sessionId, let cached = contexts[key] {
                if !cached.isExpired {
                    contexts[key]?.lastUsedAt = Date()
                    scheduleExpiryTimer()
                    resetDaemonTimer()
                    return cached.context
                }
                cached.context.invalidate()
                contexts.removeValue(forKey: key)
            }

            // Need fresh auth (first time for this session, or always for unidentifiable callers)
            let context = LAContext()
            context.touchIDAuthenticationAllowableReuseDuration = SessionManager.biometricReuseDuration

            // Use deviceOwnerAuthentication which accepts Touch ID, Apple Watch,
            // or device password — works on machines without biometrics and
            // supports the "Use Password" fallback in the Touch ID dialog.
            var authError: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authError) else {
                let msg = authError?.localizedDescription ?? "Authentication not available"
                throw EnclaveError.biometricFailed(msg)
            }

            // Synchronous authentication evaluation
            let semaphore = DispatchSemaphore(value: 0)
            var evalError: Error?

            context.evaluatePolicy(
                .deviceOwnerAuthentication,
                localizedReason: reason()
            ) { success, error in
                if !success {
                    evalError = error
                }
                semaphore.signal()
            }

            let waitResult = semaphore.wait(timeout: .now() + SessionManager.biometricTimeoutSeconds)
            if waitResult == .timedOut {
                context.invalidate()
                throw EnclaveError.biometricFailed("Biometric prompt timed out after \(Int(SessionManager.biometricTimeoutSeconds))s")
            }

            if let error = evalError {
                throw EnclaveError.biometricFailed(error.localizedDescription)
            }

            // Only cache if the process has a session identity to scope to.
            // Unidentifiable callers get a fresh context every time.
            if let key = sessionId {
                contexts[key] = CachedContext(context: context, lastUsedAt: Date())
                scheduleExpiryTimer()
            }
            resetDaemonTimer()

            return context
        }
    }

    /// Invalidate all sessions (used by lock command, sleep/lock events).
    func invalidateAllSessions() {
        queue.sync {
            for (_, cached) in contexts {
                cached.context.invalidate()
            }
            contexts.removeAll()
            expiryTimer?.cancel()
            expiryTimer = nil
        }
    }

    /// Resets the daemon shutdown timer (no Touch ID). Call for any IPC so the
    /// process stays up while clients use ping, encrypt, etc., not only decrypt.
    func noteIpcActivity() {
        queue.async { [weak self] in
            self?.resetDaemonTimer()
        }
    }

    /// Whether the given session has an unexpired cached context.
    /// Always returns false for unidentifiable callers (they never cache).
    func isSessionWarm(sessionId: String?) -> Bool {
        guard let key = sessionId else { return false }
        return queue.sync {
            guard let cached = contexts[key] else { return false }
            return !cached.isExpired
        }
    }

    /// Whether any session has an unexpired cached context.
    func hasAnySessions() -> Bool {
        return queue.sync {
            return contexts.values.contains { !$0.isExpired }
        }
    }

    // MARK: - Private

    /// Schedules a timer for when the next cached session goes idle. Must be
    /// called on `queue`.
    private func scheduleExpiryTimer() {
        expiryTimer?.cancel()
        expiryTimer = nil
        guard let oldest = contexts.values.map(\.lastUsedAt).min() else { return }

        let delay = max(0, SessionManager.sessionIdleTimeout - Date().timeIntervalSince(oldest))
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + delay, leeway: .seconds(1))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let expiredKeys = self.contexts.filter { $0.value.isExpired }.map(\.key)
            for key in expiredKeys {
                self.contexts.removeValue(forKey: key)?.context.invalidate()
            }
            self.scheduleExpiryTimer()
            if !expiredKeys.isEmpty {
                self.onSessionsExpired?()
            }
        }
        timer.resume()
        expiryTimer = timer
    }

    private func resetDaemonTimer() {
        daemonTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + SessionManager.daemonInactivityTimeout)
        timer.setEventHandler { [weak self] in
            self?.onDaemonTimeout?()
        }
        timer.resume()
        daemonTimer = timer
    }

    // MARK: - System Notifications

    private func setupSystemNotifications() {
        let workspace = NSWorkspace.shared
        let notificationCenter = workspace.notificationCenter

        // Screen lock / sleep → invalidate ALL sessions
        notificationCenter.addObserver(
            forName: NSWorkspace.willSleepNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.invalidateAllSessions()
        }

        notificationCenter.addObserver(
            forName: NSWorkspace.sessionDidResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.invalidateAllSessions()
        }

        notificationCenter.addObserver(
            forName: NSWorkspace.screensDidSleepNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.invalidateAllSessions()
        }

        // Also invalidate when screens lock (available on macOS 13+)
        DistributedNotificationCenter.default().addObserver(
            forName: NSNotification.Name("com.apple.screenIsLocked"),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.invalidateAllSessions()
        }
    }
}
