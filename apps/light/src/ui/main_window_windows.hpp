#pragma once

#include "platform/utf8.hpp"  // Defines NOMINMAX and WIN32_LEAN_AND_MEAN before <windows.h>.
#include "ui/switch_windows.hpp"
#include "ui/tray_controller.hpp"
#include "ui/windows_resources.h"

#include <algorithm>
#include <cstddef>
#include <functional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace monky::light::ui {

// The main window: the call and its controls, for who does not want to find
// everything in the tray menu. Like the settings panel, it keeps no state: it
// draws the tray's presentation and sends the tray's commands. Closing it
// leaves the Light running in the tray.
class WindowsMainWindow final {
 public:
  WindowsMainWindow(TrayController& controller, std::function<void()> openChat, std::function<void()> openSettings)
      : controller_(controller), openChat_(std::move(openChat)), openSettings_(std::move(openSettings)) {
    NONCLIENTMETRICSW metrics{};
    metrics.cbSize = sizeof(metrics);
    if (SystemParametersInfoW(SPI_GETNONCLIENTMETRICS, sizeof(metrics), &metrics, 0)) {
      font_ = CreateFontIndirectW(&metrics.lfMessageFont);
    }
    dpi_ = static_cast<int>(GetDpiForSystem());
    instance_ = GetModuleHandleW(nullptr);
    WNDCLASSEXW description{};
    description.cbSize = sizeof(description);
    description.lpfnWndProc = &WindowsMainWindow::proc;
    description.hInstance = instance_;
    description.hIcon = LoadIconW(instance_, MAKEINTRESOURCEW(MONKY_PROGRAM_ICON));
    // IDC_ARROW is an ANSI resource name in this build, which defines no UNICODE.
    description.hCursor = LoadCursorA(nullptr, IDC_ARROW);
    description.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    description.lpszClassName = kClassName;
    if (!RegisterClassExW(&description)) {
      if (font_) DeleteObject(font_);
      throw std::runtime_error("Could not register the main window");
    }
    RECT frame{0, 0, scale(kWidth), scale(kHeight)};
    constexpr DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    AdjustWindowRectEx(&frame, style, FALSE, 0);
    window_ = CreateWindowExW(0, kClassName, L"", style, CW_USEDEFAULT, CW_USEDEFAULT, frame.right - frame.left,
                              frame.bottom - frame.top, nullptr, nullptr, instance_, this);
    if (!window_) {
      UnregisterClassW(kClassName, instance_);
      if (font_) DeleteObject(font_);
      throw std::runtime_error("Could not create the main window");
    }
    build();
    controller_.showCallList(true);
    update(controller_.presentation());
    ShowWindow(window_, SW_SHOWNORMAL);
    SetForegroundWindow(window_);
    SetFocus(channels_);
  }

  ~WindowsMainWindow() {
    controller_.showCallList(false);
    if (window_) DestroyWindow(window_);
    UnregisterClassW(kClassName, instance_);
    if (font_) DeleteObject(font_);
  }

  WindowsMainWindow(const WindowsMainWindow&) = delete;
  WindowsMainWindow& operator=(const WindowsMainWindow&) = delete;

  // True once the user closed it; the tray then destroys this object.
  bool closed() const { return closed_; }

  void focus() {
    if (IsIconic(window_)) ShowWindow(window_, SW_RESTORE);
    SetForegroundWindow(window_);
  }

  // Interface thread, whenever the tray redraws. Only touches what changed.
  void update(const Presentation& view) {
    const auto& text = *view.text;
    setControlText(window_, view.serverName.empty() ? std::string(text.application)
                                                    : view.serverName + " · " + text.application);
    setControlText(status_, view.status);
    setControlText(channelsLabel_, view.connected && view.channels.empty() ? text.noChannels : text.channels);
    setControlText(callLabel_, text.inThisCall);
    setControlText(join_, text.joinChannel);
    setControlText(leave_, text.leaveChannel);
    setControlText(mute_, view.muteLabel);
    setControlText(deafen_, view.deafenLabel);
    setControlText(chat_, text.textChat);
    setControlText(settings_, text.settings);
    setControlText(reconnect_, text.reconnectNow);
    setControlText(switchServer_, text.switchServer);
    setControlText(hint_, text.staysNearClock);

    // The row the user chose stays chosen; at first, the channel of the call.
    const auto chosen = chosenChannel();
    const auto find = [&](auto matches) {
      const auto found = std::find_if(view.channels.begin(), view.channels.end(), matches);
      return found == view.channels.end() ? -1 : static_cast<int>(found - view.channels.begin());
    };
    auto selection = find([&](const MenuEntry& channel) { return !chosen.empty() && channel.id == chosen; });
    if (selection < 0) selection = find([](const MenuEntry& channel) { return channel.selected; });
    if (selection < 0 && !view.channels.empty()) selection = 0;
    fill(channels_, channelLines_, channelLines(view));
    rows_ = view.channels;
    if (SendMessageW(channels_, LB_GETCURSEL, 0, 0) != selection) {
      SendMessageW(channels_, LB_SETCURSEL, static_cast<WPARAM>(selection), 0);
    }
    fill(call_, callLines_, callLines(view));

    canJoin_ = view.canJoin;
    enableJoin();
    enable(leave_, view.canLeave);
    WindowsSwitch::set(mute_, view.muteChecked);
    enable(mute_, view.muteEnabled);
    WindowsSwitch::set(deafen_, view.deafenChecked);
    enable(deafen_, view.deafenEnabled);
    enable(chat_, view.connected);
    enable(switchServer_, view.canSwitchServer);
  }

  // Tab and the arrows for this window, from the tray's message loop.
  bool dialogMessage(MSG& message) {
    if (!window_ || (message.hwnd != window_ && !IsChild(window_, message.hwnd))) return false;
    return IsDialogMessageW(window_, &message) != FALSE;
  }

 private:
  static constexpr wchar_t kClassName[] = L"MonkyLightMain";
  static constexpr int kWidth = 380;
  static constexpr int kHeight = 544;
  static constexpr int kChannelList = 401;
  static constexpr int kCallList = 402;
  static constexpr int kJoin = 403;
  static constexpr int kLeave = 404;
  static constexpr int kMute = 405;
  static constexpr int kDeafen = 406;
  static constexpr int kChat = 407;
  static constexpr int kSettings = 408;
  static constexpr int kReconnect = 409;
  static constexpr int kSwitchServer = 410;

  int scale(int value) const { return MulDiv(value, dpi_, 96); }

  HWND add(const wchar_t* type, DWORD style, int x, int y, int width, int height, int identifier = 0,
           DWORD extended = 0) {
    const auto control = CreateWindowExW(extended, type, L"", WS_CHILD | WS_VISIBLE | style, scale(x), scale(y),
                                         scale(width), scale(height), window_,
                                         reinterpret_cast<HMENU>(static_cast<INT_PTR>(identifier)), instance_, nullptr);
    if (control && font_) SendMessageW(control, WM_SETFONT, reinterpret_cast<WPARAM>(font_), TRUE);
    return control;
  }

  void build() {
    constexpr int margin = 16;
    constexpr int inner = kWidth - 2 * margin;
    constexpr int half = (inner - 8) / 2;
    constexpr DWORD list = WS_TABSTOP | WS_VSCROLL | LBS_NOINTEGRALHEIGHT | LBS_NOTIFY;
    int y = margin;
    const auto label = [&] {
      const auto control = add(L"STATIC", SS_NOPREFIX | SS_ENDELLIPSIS, margin, y, inner, 18);
      y += 20;
      return control;
    };
    const auto pair = [&](HWND& left, int leftIdentifier, HWND& right, int rightIdentifier) {
      left = add(L"BUTTON", WS_TABSTOP | BS_PUSHBUTTON, margin, y, half, 28, leftIdentifier);
      right = add(L"BUTTON", WS_TABSTOP | BS_PUSHBUTTON, margin + half + 8, y, half, 28, rightIdentifier);
      y += 34;
    };
    const auto toggle = [&](int identifier) {
      const auto control = add(L"BUTTON", WS_TABSTOP | BS_AUTOCHECKBOX, margin, y, inner, 26, identifier);
      if (control) WindowsSwitch::attach(control);
      y += 30;
      return control;
    };
    status_ = label();
    y += 6;
    // A list takes its accessible name from the label created right before it.
    channelsLabel_ = label();
    channels_ = add(L"LISTBOX", list, margin, y, inner, 112, kChannelList, WS_EX_CLIENTEDGE);
    y += 120;
    pair(join_, kJoin, leave_, kLeave);
    y += 6;
    callLabel_ = label();
    call_ = add(L"LISTBOX", list, margin, y, inner, 96, kCallList, WS_EX_CLIENTEDGE);
    y += 104;
    mute_ = toggle(kMute);
    deafen_ = toggle(kDeafen);
    y += 6;
    pair(chat_, kChat, settings_, kSettings);
    pair(reconnect_, kReconnect, switchServer_, kSwitchServer);
    y += 4;
    hint_ = add(L"STATIC", SS_NOPREFIX, margin, y, inner, 34);
  }

  static void fill(HWND list, std::vector<std::string>& shown, std::vector<std::string> lines) {
    if (shown == lines) return;
    const auto top = SendMessageW(list, LB_GETTOPINDEX, 0, 0);
    const auto selection = SendMessageW(list, LB_GETCURSEL, 0, 0);
    SendMessageW(list, WM_SETREDRAW, FALSE, 0);
    SendMessageW(list, LB_RESETCONTENT, 0, 0);
    for (const auto& line : lines) {
      SendMessageW(list, LB_ADDSTRING, 0, reinterpret_cast<LPARAM>(controlText(line).c_str()));
    }
    if (selection >= 0) SendMessageW(list, LB_SETCURSEL, static_cast<WPARAM>(selection), 0);
    SendMessageW(list, LB_SETTOPINDEX, static_cast<WPARAM>(top), 0);
    SendMessageW(list, WM_SETREDRAW, TRUE, 0);
    InvalidateRect(list, nullptr, TRUE);
    shown = std::move(lines);
  }

  // A disabled control would keep the focus and leave the keyboard nowhere.
  void enable(HWND control, bool wanted) {
    if (!wanted && GetFocus() == control) SetFocus(channels_);
    if ((IsWindowEnabled(control) != FALSE) != wanted) EnableWindow(control, wanted);
  }

  std::string chosenChannel() const {
    const auto index = SendMessageW(channels_, LB_GETCURSEL, 0, 0);
    return index >= 0 && static_cast<std::size_t>(index) < rows_.size() ? rows_[static_cast<std::size_t>(index)].id
                                                                       : std::string();
  }

  bool joinable() const {
    const auto index = SendMessageW(channels_, LB_GETCURSEL, 0, 0);
    return canJoin_ && index >= 0 && static_cast<std::size_t>(index) < rows_.size() &&
           !rows_[static_cast<std::size_t>(index)].selected;
  }

  void enableJoin() { enable(join_, joinable()); }

  void join() {
    if (joinable()) controller_.join(chosenChannel());
  }

  void command(int identifier, int notification) {
    if (identifier == IDOK) {
      // Enter: the chosen channel, or the button with the focus.
      const auto focused = GetFocus();
      if (focused == channels_) join();
      else if (focused && focused != call_ && GetParent(focused) == window_) SendMessageW(focused, BM_CLICK, 0, 0);
      return;
    }
    if (identifier == kChannelList) {
      if (notification == LBN_DBLCLK) join();
      else if (notification == LBN_SELCHANGE) enableJoin();
      return;
    }
    if (notification != BN_CLICKED) return;
    switch (identifier) {
      case kJoin: join(); break;
      case kLeave: controller_.leave(); break;
      case kMute: controller_.setMuted(WindowsSwitch::on(mute_)); break;
      case kDeafen: controller_.setDeafened(WindowsSwitch::on(deafen_)); break;
      case kChat: openChat_(); break;
      case kSettings: openSettings_(); break;
      case kReconnect: controller_.reconnect(); break;
      case kSwitchServer: controller_.switchServer(); break;
      default: break;
    }
  }

  static LRESULT CALLBACK proc(HWND window, UINT message, WPARAM first, LPARAM second) {
    if (message == WM_NCCREATE) {
      const auto* creation = reinterpret_cast<const CREATESTRUCTW*>(second);
      SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(creation->lpCreateParams));
    }
    auto* self = reinterpret_cast<WindowsMainWindow*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (!self) return DefWindowProcW(window, message, first, second);
    try {
      if (message == WM_COMMAND) {
        self->command(LOWORD(first), HIWORD(first));
        return 0;
      }
      if (message == WM_CLOSE) {
        // Hidden now, destroyed by the tray right after.
        self->closed_ = true;
        ShowWindow(window, SW_HIDE);
        return 0;
      }
      if (message == WM_ACTIVATE) {
        // Back from another window, the keyboard returns to where it was.
        if (LOWORD(first) == WA_INACTIVE) self->focused_ = GetFocus();
        else if (self->focused_ && HIWORD(first) == 0) {
          SetFocus(IsWindowEnabled(self->focused_) ? self->focused_ : self->channels_);
          return 0;
        }
      }
    } catch (const std::exception&) {
      // A failed window or name must not end the process.
    }
    return DefWindowProcW(window, message, first, second);
  }

  TrayController& controller_;
  std::function<void()> openChat_;
  std::function<void()> openSettings_;
  HINSTANCE instance_ = nullptr;
  HWND window_ = nullptr;
  HWND status_ = nullptr;
  HWND channelsLabel_ = nullptr;
  HWND channels_ = nullptr;
  HWND join_ = nullptr;
  HWND leave_ = nullptr;
  HWND callLabel_ = nullptr;
  HWND call_ = nullptr;
  HWND mute_ = nullptr;
  HWND deafen_ = nullptr;
  HWND chat_ = nullptr;
  HWND settings_ = nullptr;
  HWND reconnect_ = nullptr;
  HWND switchServer_ = nullptr;
  HWND hint_ = nullptr;
  HWND focused_ = nullptr;
  std::vector<MenuEntry> rows_;
  std::vector<std::string> channelLines_;
  std::vector<std::string> callLines_;
  HFONT font_ = nullptr;
  int dpi_ = 96;
  bool canJoin_ = false;
  bool closed_ = false;
};

}  // namespace monky::light::ui
