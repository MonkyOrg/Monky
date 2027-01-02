#pragma once

#include "ui/chat_controller.hpp"
#include "ui/tray_controller.hpp"

#include <functional>
#include <memory>
#include <string>

namespace monky::light::ui {

// The main window on macOS: the server as a tree of channels and the people in
// them, the controls of the call and the text chat. It keeps no state: it draws
// the tray's presentation and sends the tray's commands. Closing it leaves the
// Light running in the menu bar. Main thread.
class MacMainWindow final {
 public:
  // `closed` runs once the user closed the window; the tray then releases it
  // outside the window's own callback.
  MacMainWindow(TrayController& controller, ChatController& chat, std::function<void()> openSettings,
                std::function<void()> closed);
  ~MacMainWindow();
  MacMainWindow(const MacMainWindow&) = delete;
  MacMainWindow& operator=(const MacMainWindow&) = delete;

  bool closed() const;
  void focus();
  void focusChat();
  void update(const Presentation& view);
  void updateChat(ChatChange change);
  // A failure, which without notifications would otherwise wait in the menu.
  void notice(const std::string& detail);

  struct Impl;

 private:
  std::unique_ptr<Impl> impl_;
};

}  // namespace monky::light::ui
