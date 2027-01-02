#pragma once

#include "ui/chat_controller.hpp"

#include <memory>

@class NSView;

namespace monky::light::ui {

// The text chat inside the main window on macOS, created and released with it;
// going away also stops the core from reading chat. Main thread.
class MacChatPanel final {
 public:
  MacChatPanel(ChatController& chat, const Strings& text);
  ~MacChatPanel();
  MacChatPanel(const MacChatPanel&) = delete;
  MacChatPanel& operator=(const MacChatPanel&) = delete;

  NSView* view() const;
  // Puts the keyboard in the message field.
  void focus();
  void update(ChatChange change);
  // The language changed in the settings panel; what is being typed stays.
  void relabel(const Strings& text);

  struct Impl;

 private:
  std::unique_ptr<Impl> impl_;
};

}  // namespace monky::light::ui
