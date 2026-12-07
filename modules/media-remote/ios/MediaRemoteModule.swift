import ExpoModulesCore
import MediaPlayer

/**
 * Adds track-level remote commands that expo-audio (SDK 54) does not expose:
 * next / previous / stop. Play and pause stay on expo-audio's MediaController
 * so Control Center and Bluetooth keep working without double-handling.
 */
public class MediaRemoteModule: Module {
  private var enabled = false
  private var stopTarget: Any?
  private var nextTarget: Any?
  private var previousTarget: Any?

  public func definition() -> ModuleDefinition {
    Name("MediaRemote")

    Events("onRemoteCommand")

    Function("setEnabled") { (value: Bool) in
      DispatchQueue.main.async {
        if value {
          self.enableCommands()
        } else {
          self.disableCommands()
        }
      }
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.disableCommands()
      }
    }
  }

  private func enableCommands() {
    if enabled {
      return
    }
    enabled = true
    let center = MPRemoteCommandCenter.shared()

    stopTarget = center.stopCommand.addTarget { [weak self] _ in
      self?.emitCommand("stop")
      return .success
    }
    nextTarget = center.nextTrackCommand.addTarget { [weak self] _ in
      self?.emitCommand("next")
      return .success
    }
    previousTarget = center.previousTrackCommand.addTarget { [weak self] _ in
      self?.emitCommand("previous")
      return .success
    }

    center.stopCommand.isEnabled = true
    center.nextTrackCommand.isEnabled = true
    center.previousTrackCommand.isEnabled = true
  }

  private func disableCommands() {
    guard enabled else {
      return
    }
    enabled = false
    let center = MPRemoteCommandCenter.shared()

    if let stopTarget {
      center.stopCommand.removeTarget(stopTarget)
    }
    if let nextTarget {
      center.nextTrackCommand.removeTarget(nextTarget)
    }
    if let previousTarget {
      center.previousTrackCommand.removeTarget(previousTarget)
    }

    stopTarget = nil
    nextTarget = nil
    previousTarget = nil

    center.stopCommand.isEnabled = false
    center.nextTrackCommand.isEnabled = false
    center.previousTrackCommand.isEnabled = false
  }

  private func emitCommand(_ command: String) {
    sendEvent("onRemoteCommand", [
      "command": command
    ])
  }
}
