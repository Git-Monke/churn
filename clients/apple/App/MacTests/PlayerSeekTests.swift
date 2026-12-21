import AppKit
import AVFoundation
import AVKit
import Testing
@testable import Churn

@Suite struct PlayerSeekTests {
    @MainActor @Test func controlsAreAttachedBeforeTheFirstItemLoads() {
        let playback = MacPlayback()
        let host = PlayerHost(player: playback.player, notifications: NotificationCenter())
        #expect(host.video.player === playback.player)
        #expect(host.video.player?.currentItem == nil)
        #expect(host.video.controlsStyle == .inline)

        let item = AVPlayerItem(asset: AVMutableComposition())
        playback.player.replaceCurrentItem(with: item)
        #expect(host.video.player?.currentItem === item)
        playback.player.replaceCurrentItem(with: nil)
    }

    @MainActor @Test func idleButtonsHideBeforeTheExitAnimationStarts() throws {
        let notifications = NotificationCenter()
        let host = PlayerHost(player: AVPlayer(), notifications: notifications, installMonitor: { _ in nil })
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 360),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: true)
        window.contentView = host
        defer {
            host.stopListening()
            window.contentView = nil
        }
        let kinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
        let buttons = try kinds.map { kind in try #require(window.standardWindowButton(kind)) }
        #expect(window.backgroundColor == NSColor.black)

        // Simulate AppKit owning the buttons while the pointer is idle.
        for button in buttons { button.isHidden = false }
        notifications.post(name: NSWindow.willExitFullScreenNotification, object: window)
        #expect(buttons.allSatisfy { $0.isHidden })
        // A pointer move during the transition wins over the previous idle state.
        host.showControls = true
        notifications.post(name: NSWindow.didExitFullScreenNotification, object: window)
        #expect(buttons.allSatisfy { !$0.isHidden })
        host.showControls = false
        #expect(buttons.allSatisfy { $0.isHidden })
    }

    @MainActor @Test func spaceTogglesOnlyWhenTheWindowOwnsFocus() throws {
        var toggles = 0
        func handle(focused: Bool, modifiers: NSEvent.ModifierFlags = [], repeating: Bool = false) throws -> Bool {
            let event = try #require(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0,
                windowNumber: 0, context: nil, characters: " ", charactersIgnoringModifiers: " ",
                isARepeat: repeating, keyCode: 49))
            return PlayerSeek.handleWindowSpace(event, windowHasFocus: focused) { toggles += 1 }
        }
        #expect(try handle(focused: true))
        #expect(try handle(focused: true, repeating: true))
        #expect(try !handle(focused: false))
        for modifier in [NSEvent.ModifierFlags.command, .control, .shift, .option, .function] {
            #expect(try !handle(focused: true, modifiers: modifier))
        }
        #expect(toggles == 1)
    }

    @Test func arrowKeysUseTenSecondSteps() {
        // AppKit adds function and numericPad flags to arrow events.
        #expect(PlayerSeek.offset(key: .leftArrow, modifiers: [.function, .numericPad]) == -10)
        #expect(PlayerSeek.offset(key: .rightArrow, modifiers: []) == 10)
        #expect(PlayerSeek.offset(key: .upArrow, modifiers: []) == nil)
        #expect(PlayerSeek.offset(key: nil, modifiers: []) == nil)
    }

    @Test func shiftArrowsUseThirtySecondSteps() {
        #expect(PlayerSeek.offset(key: .leftArrow, modifiers: [.shift, .function, .numericPad]) == -30)
        #expect(PlayerSeek.offset(key: .rightArrow, modifiers: .shift) == 30)
        #expect(PlayerSeek.offset(key: .downArrow, modifiers: .shift) == nil)
    }

    @Test func otherShortcutsStayWithTheSystem() {
        for flag in [NSEvent.ModifierFlags.command, .option, .control] {
            #expect(PlayerSeek.offset(key: .rightArrow, modifiers: flag) == nil)
            #expect(PlayerSeek.offset(key: .leftArrow, modifiers: flag) == nil)
            #expect(PlayerSeek.offset(key: .rightArrow, modifiers: [flag, .shift]) == nil)
        }
    }

    @Test func doubleClickLeavesControlsAndLetterboxingAlone() {
        let bounds = CGRect(x: 0, y: 0, width: 800, height: 400)
        let video = bounds.insetBy(dx: 60, dy: 0)
        #expect(PlayerSeek.isVideoPoint(CGPoint(x: 400, y: 200), bounds: bounds, video: video))
        #expect(!PlayerSeek.isVideoPoint(CGPoint(x: 40, y: 200), bounds: bounds, video: video))
        #expect(!PlayerSeek.isVideoPoint(CGPoint(x: 400, y: 20), bounds: bounds, video: video))
        #expect(!PlayerSeek.isVideoPoint(CGPoint(x: 710, y: 380), bounds: bounds, video: video))
    }

    @Test func timestampsUseActualPlaybackSeconds() {
        #expect(PlayerSeek.clock(0) == "0:00")
        #expect(PlayerSeek.clock(156.57) == "2:37")
        #expect(PlayerSeek.clock(3602.1) == "1:00:02")
        #expect(PlayerSeek.clock(-1) == nil)
        #expect(PlayerSeek.clock(.nan) == nil)
        #expect(PlayerSeek.clock(.infinity) == nil)
    }

    @Test func seekingRespectsMediaBounds() {
        #expect(PlayerSeek.target(position: 5, offset: -10, duration: 90) == 0)
        #expect(PlayerSeek.target(position: 83, offset: 10, duration: 90) == 90)
        #expect(PlayerSeek.target(position: 42.5, offset: -10, duration: 90) == 32.5)
        #expect(PlayerSeek.target(position: 42.5, offset: 10, duration: .nan) == 52.5)
        #expect(PlayerSeek.target(position: .nan, offset: 10, duration: 90) == nil)
    }

    @MainActor @Test func keyMonitorOnlyConsumesSuccessfulSeeks() throws {
        let right = try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [.shift, .function, .numericPad],
            timestamp: 0, windowNumber: 0, context: nil, characters: "\u{f703}",
            charactersIgnoringModifiers: "\u{f703}", isARepeat: false, keyCode: 124))
        var landed: CMTime?
        func handle(editing: Bool, status: AVPlayerItem.Status) -> NSEvent? {
            PlayerSeek.handleKey(right, editingText: editing) { offset in
                PlayerSeek.jump(by: offset, status: status, position: 156.5, duration: 600) { landed = $0 }
            }
        }
        let editing = handle(editing: true, status: .readyToPlay)
        let waiting = handle(editing: false, status: .unknown)
        #expect(editing === right)
        #expect(waiting === right)
        #expect(landed == nil)
        let handled = handle(editing: false, status: .readyToPlay)
        #expect(handled == nil)
        #expect(landed?.seconds == 186.5)
    }

    @MainActor @Test func seekFeedbackRestartsAndClearsAfterTheLatestJump() async throws {
        let playback = MacPlayback()
        let first = playback.showSeekTimestamp(at: 156) { _ in }
        #expect(playback.seekTimestamp == "2:36")
        let latest = playback.showSeekTimestamp(at: 186) { delay in
            #expect(delay == .milliseconds(1250))
        }
        #expect(first?.isCancelled == true)
        #expect(playback.seekTimestamp == "3:06")
        await latest?.value
        #expect(playback.seekTimestamp == nil)
    }
}
