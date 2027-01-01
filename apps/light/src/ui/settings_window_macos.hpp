#pragma once

#include "ui/tray_controller.hpp"

#include <functional>
#include <memory>
#include <string>

namespace monky::light::ui {

// The settings panel on macOS: created when the tray opens it and released
// after it closes. It keeps no state of its own: it draws the tray's
// presentation and sends the tray's commands. Main thread.
class MacSettingsWindow final {
 public:
  // `changed` asks the tray to redraw after a change the core does not report.
  // `closed` runs once the user closed the window; the tray then releases it
  // outside the window's own callback.
  MacSettingsWindow(TrayController& controller, std::function<void()> changed, std::function<void()> closed);
  ~MacSettingsWindow();
  MacSettingsWindow(const MacSettingsWindow&) = delete;
  MacSettingsWindow& operator=(const MacSettingsWindow&) = delete;

  bool closed() const;
  void focus();
  void update(const Presentation& view);
  // A failure, which without notifications would otherwise wait in the menu.
  void notice(const std::string& detail);

  struct Impl;

 private:
  std::unique_ptr<Impl> impl_;
};

}  // namespace monky::light::ui
