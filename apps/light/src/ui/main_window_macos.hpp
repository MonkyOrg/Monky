#pragma once

#include "ui/tray_controller.hpp"

#include <functional>
#include <memory>
#include <string>

namespace monky::light::ui {

// The main window on macOS: the call and its controls. It keeps no state: it
// draws the tray's presentation and sends the tray's commands. Closing it
// leaves the Light running in the menu bar. Main thread.
class MacMainWindow final {
 public:
  // `closed` runs once the user closed the window; the tray then releases it
  // outside the window's own callback.
  MacMainWindow(TrayController& controller, std::function<void()> openChat, std::function<void()> openSettings,
                std::function<void()> closed);
  ~MacMainWindow();
  MacMainWindow(const MacMainWindow&) = delete;
  MacMainWindow& operator=(const MacMainWindow&) = delete;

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
