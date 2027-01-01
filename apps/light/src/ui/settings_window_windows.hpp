#pragma once

#include "platform/utf8.hpp"  // Defines NOMINMAX and WIN32_LEAN_AND_MEAN before <windows.h>.
#include "ui/tray_controller.hpp"
#include "ui/windows_resources.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace monky::light::ui {

// The settings panel, created when the tray opens it and destroyed when it
// closes. It keeps no state of its own: it draws the tray's presentation and
// sends the tray's commands, so a refused change goes back to what is in use.
class WindowsSettingsWindow final {
 public:
  // `changed` asks the tray to redraw after a change the core does not report.
  WindowsSettingsWindow(TrayController& controller, std::function<void()> changed)
      : controller_(controller), changed_(std::move(changed)) {
    NONCLIENTMETRICSW metrics{};
    metrics.cbSize = sizeof(metrics);
    if (SystemParametersInfoW(SPI_GETNONCLIENTMETRICS, sizeof(metrics), &metrics, 0)) {
      font_ = CreateFontIndirectW(&metrics.lfMessageFont);
    }
    dpi_ = static_cast<int>(GetDpiForSystem());
    instance_ = GetModuleHandleW(nullptr);
    WNDCLASSEXW description{};
    description.cbSize = sizeof(description);
    description.lpfnWndProc = &WindowsSettingsWindow::proc;
    description.hInstance = instance_;
    description.hIcon = LoadIconW(instance_, MAKEINTRESOURCEW(MONKY_PROGRAM_ICON));
    // IDC_ARROW is an ANSI resource name in this build, which defines no UNICODE.
    description.hCursor = LoadCursorA(nullptr, IDC_ARROW);
    description.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    description.lpszClassName = kClassName;
    if (!RegisterClassExW(&description)) throw std::runtime_error("Could not register the settings window");
    RECT frame{0, 0, scale(kWidth), scale(kHeight)};
    constexpr DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    AdjustWindowRectEx(&frame, style, FALSE, 0);
    window_ = CreateWindowExW(0, kClassName, L"", style, CW_USEDEFAULT, CW_USEDEFAULT, frame.right - frame.left,
                              frame.bottom - frame.top, nullptr, nullptr, instance_, this);
    if (!window_) {
      UnregisterClassW(kClassName, instance_);
      if (font_) DeleteObject(font_);
      throw std::runtime_error("Could not create the settings window");
    }
    build();
    update(controller_.presentation());
    ShowWindow(window_, SW_SHOWNORMAL);
    SetForegroundWindow(window_);
    SetFocus(languages_.control);
  }

  ~WindowsSettingsWindow() {
    if (window_) DestroyWindow(window_);
    UnregisterClassW(kClassName, instance_);
    if (font_) DeleteObject(font_);
  }

  WindowsSettingsWindow(const WindowsSettingsWindow&) = delete;
  WindowsSettingsWindow& operator=(const WindowsSettingsWindow&) = delete;

  // True once the user closed it; the tray then destroys this object.
  bool closed() const { return closed_; }

  void focus() {
    if (IsIconic(window_)) ShowWindow(window_, SW_RESTORE);
    SetForegroundWindow(window_);
  }

  // Interface thread, whenever the tray redraws. Only touches what changed.
  void update(const Presentation& view) {
    if (text_ != view.text) {
      text_ = view.text;
      relabel();
    }
    fill(languages_, view.languages);
    fill(inputs_, view.inputs);
    fill(outputs_, view.outputs);
    check(pushToTalk_, view.pushToTalkChecked);
    check(startup_, view.startupChecked);
    EnableWindow(startup_, view.startupAvailable);
    // Never hidden: a switch that cannot be used here says why.
    setText(startupNote_, view.startupAvailable ? "" : text_->startupUnavailable);
    setText(key_, std::string(text_->pushToTalkKey) + ": " + view.pushToTalkKeyName);
    EnableWindow(removeKey_, view.hasPushToTalkKey);
  }

  // Tab and Escape for this window, and the key being chosen, from the tray's
  // message loop: a dialog would otherwise take the keys for itself.
  bool dialogMessage(MSG& message) {
    if (!window_ || (message.hwnd != window_ && !IsChild(window_, message.hwnd))) return false;
    if (capturing_ && capture(message)) return true;
    return IsDialogMessageW(window_, &message) != FALSE;
  }

 private:
  static constexpr wchar_t kClassName[] = L"MonkyLightSettings";
  static constexpr int kWidth = 440;
  static constexpr int kHeight = 388;
  static constexpr int kLanguage = 301;
  static constexpr int kInput = 302;
  static constexpr int kOutput = 303;
  static constexpr int kPushToTalk = 304;
  static constexpr int kChangeKey = 305;
  static constexpr int kRemoveKey = 306;
  static constexpr int kStartup = 307;
  static constexpr UINT kCatchUp = WM_APP + 1;

  struct List {
    HWND label = nullptr;
    HWND control = nullptr;
    std::vector<MenuEntry> rows;
  };

  static std::wstring wide(const std::string& value) {
    try {
      return wideFromUtf8(value);
    } catch (const std::exception&) {
      return L"?";
    }
  }

  int scale(int value) const { return MulDiv(value, dpi_, 96); }

  HWND add(const wchar_t* type, DWORD style, int x, int y, int width, int height, int identifier = 0) {
    const auto control = CreateWindowExW(0, type, L"", WS_CHILD | WS_VISIBLE | style, scale(x), scale(y),
                                         scale(width), scale(height), window_,
                                         reinterpret_cast<HMENU>(static_cast<INT_PTR>(identifier)), instance_, nullptr);
    if (control && font_) SendMessageW(control, WM_SETFONT, reinterpret_cast<WPARAM>(font_), TRUE);
    return control;
  }

  void build() {
    constexpr int margin = 16;
    constexpr int inner = kWidth - 2 * margin;
    int y = margin;
    const auto list = [&](List& target, int identifier) {
      target.label = add(L"STATIC", SS_NOPREFIX, margin, y, inner, 18);
      // The height of a drop-down list includes the open list.
      target.control = add(L"COMBOBOX", WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST, margin, y + 19, inner, 240,
                           identifier);
      y += 56;
    };
    list(languages_, kLanguage);
    list(inputs_, kInput);
    list(outputs_, kOutput);
    pushToTalk_ = addSwitch(margin, y, inner, kPushToTalk);
    y += 36;
    key_ = add(L"STATIC", SS_NOPREFIX | SS_ENDELLIPSIS, margin, y, inner, 18);
    y += 22;
    changeKey_ = add(L"BUTTON", WS_TABSTOP | BS_PUSHBUTTON, margin, y, 130, 26, kChangeKey);
    removeKey_ = add(L"BUTTON", WS_TABSTOP | BS_PUSHBUTTON, margin + 138, y, 130, 26, kRemoveKey);
    y += 30;
    hint_ = add(L"STATIC", SS_NOPREFIX, margin, y, inner, 34);
    y += 38;
    startup_ = addSwitch(margin, y, inner, kStartup);
    y += 30;
    startupNote_ = add(L"STATIC", SS_NOPREFIX, margin, y, inner, 34);
  }

  // A switch that still is a check box to the system: the keyboard, the screen
  // reader and the checked state stay native, and only the drawing changes.
  HWND addSwitch(int x, int y, int width, int identifier) {
    const auto control = add(L"BUTTON", WS_TABSTOP | BS_AUTOCHECKBOX, x, y, width, 26, identifier);
    if (control) {
      switchBase_ = reinterpret_cast<WNDPROC>(
          SetWindowLongPtrW(control, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(&WindowsSettingsWindow::switchProc)));
    }
    return control;
  }

  static LRESULT CALLBACK switchProc(HWND control, UINT message, WPARAM first, LPARAM second) {
    const auto* self = reinterpret_cast<const WindowsSettingsWindow*>(
        GetWindowLongPtrW(GetParent(control), GWLP_USERDATA));
    if (!self || !self->switchBase_) return DefWindowProcW(control, message, first, second);
    if (message == WM_PAINT) {
      self->paintSwitch(control);
      return 0;
    }
    if (message == WM_ERASEBKGND) return 1;
    const auto result = CallWindowProcW(self->switchBase_, control, message, first, second);
    // The check box also draws itself outside WM_PAINT when its state changes.
    switch (message) {
      case BM_SETCHECK:
      case BM_SETSTATE:
      case WM_SETFOCUS:
      case WM_KILLFOCUS:
      case WM_ENABLE:
      case WM_SETTEXT:
      case WM_UPDATEUISTATE:
      case WM_LBUTTONDOWN:
      case WM_LBUTTONUP:
      case WM_KEYUP:
        InvalidateRect(control, nullptr, FALSE);
        break;
      default:
        break;
    }
    return result;
  }

  void paintSwitch(HWND control) const {
    PAINTSTRUCT paint{};
    const auto screen = BeginPaint(control, &paint);
    if (!screen) return;
    RECT area{};
    GetClientRect(control, &area);
    const auto device = CreateCompatibleDC(screen);
    const auto bitmap = CreateCompatibleBitmap(screen, area.right, area.bottom);
    if (device && bitmap) {
      const auto previousBitmap = SelectObject(device, bitmap);
      const auto previousFont = font_ ? SelectObject(device, font_) : nullptr;
      // System colours, so a high-contrast theme keeps both states readable.
      FillRect(device, &area, GetSysColorBrush(COLOR_BTNFACE));
      const bool enabled = IsWindowEnabled(control) != FALSE;
      const bool on = SendMessageW(control, BM_GETCHECK, 0, 0) == BST_CHECKED;
      const int height = scale(18);
      const int width = scale(34);
      RECT track{area.right - width - scale(2), (area.bottom - height) / 2, area.right - scale(2), 0};
      track.bottom = track.top + height;
      const auto previousPen = SelectObject(device, GetStockObject(NULL_PEN));
      const auto previousBrush = SelectObject(
          device, GetSysColorBrush(!enabled ? COLOR_SCROLLBAR : on ? COLOR_HIGHLIGHT : COLOR_GRAYTEXT));
      RoundRect(device, track.left, track.top, track.right, track.bottom, height, height);
      SelectObject(device, GetSysColorBrush(on ? COLOR_HIGHLIGHTTEXT : COLOR_WINDOW));
      const int inset = scale(3);
      const int knob = height - 2 * inset;
      const int left = on ? track.right - inset - knob : track.left + inset;
      Ellipse(device, left, track.top + inset, left + knob, track.top + inset + knob);
      SetBkMode(device, TRANSPARENT);
      SetTextColor(device, GetSysColor(enabled ? COLOR_BTNTEXT : COLOR_GRAYTEXT));
      std::wstring label(static_cast<std::size_t>(std::max(GetWindowTextLengthW(control), 0)) + 1, L'\0');
      label.resize(static_cast<std::size_t>(
          std::max(GetWindowTextW(control, label.data(), static_cast<int>(label.size())), 0)));
      RECT words{area.left + scale(2), area.top, track.left - scale(8), area.bottom};
      DrawTextW(device, label.c_str(), static_cast<int>(label.size()), &words,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
      const auto cues = SendMessageW(control, WM_QUERYUISTATE, 0, 0);
      if (GetFocus() == control && !(cues & UISF_HIDEFOCUS)) DrawFocusRect(device, &area);
      BitBlt(screen, 0, 0, area.right, area.bottom, device, 0, 0, SRCCOPY);
      SelectObject(device, previousBrush);
      SelectObject(device, previousPen);
      if (previousFont) SelectObject(device, previousFont);
      SelectObject(device, previousBitmap);
    }
    if (bitmap) DeleteObject(bitmap);
    if (device) DeleteDC(device);
    EndPaint(control, &paint);
  }

  void relabel() {
    setText(window_, text_->settingsTitle);
    setText(languages_.label, text_->language);
    setText(inputs_.label, text_->input);
    setText(outputs_.label, text_->output);
    setText(pushToTalk_, text_->pushToTalk);
    setText(startup_, text_->startWithSystem);
    setText(removeKey_, text_->removeKey);
    stopCapture();
  }

  // Skips equal text, which would flicker and be read again by screen readers.
  static void setText(HWND control, const std::string& value) {
    const auto wanted = wide(value);
    std::wstring current(static_cast<std::size_t>(std::max(GetWindowTextLengthW(control), 0)) + 1, L'\0');
    current.resize(static_cast<std::size_t>(
        std::max(GetWindowTextW(control, current.data(), static_cast<int>(current.size())), 0)));
    if (current != wanted) SetWindowTextW(control, wanted.c_str());
  }

  static void check(HWND control, bool wanted) {
    const bool current = SendMessageW(control, BM_GETCHECK, 0, 0) == BST_CHECKED;
    if (current != wanted) SendMessageW(control, BM_SETCHECK, static_cast<WPARAM>(wanted ? BST_CHECKED : BST_UNCHECKED), 0);
  }

  void fill(List& list, const std::vector<MenuEntry>& rows) {
    // An open list is being read by the user; it catches up when it closes.
    if (SendMessageW(list.control, CB_GETDROPPEDSTATE, 0, 0)) {
      behind_ = true;
      return;
    }
    const bool same = std::equal(rows.begin(), rows.end(), list.rows.begin(), list.rows.end(),
                                 [](const MenuEntry& a, const MenuEntry& b) { return a.id == b.id && a.name == b.name; });
    if (!same) {
      SendMessageW(list.control, CB_RESETCONTENT, 0, 0);
      for (const auto& row : rows) {
        SendMessageW(list.control, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(wide(row.name).c_str()));
      }
    }
    list.rows = rows;
    const auto selected = std::find_if(rows.begin(), rows.end(), [](const MenuEntry& row) { return row.selected; });
    const auto wanted = selected == rows.end() ? LRESULT{-1} : static_cast<LRESULT>(selected - rows.begin());
    if (SendMessageW(list.control, CB_GETCURSEL, 0, 0) != wanted) {
      SendMessageW(list.control, CB_SETCURSEL, static_cast<WPARAM>(wanted), 0);
    }
  }

  static const MenuEntry* chosen(const List& list) {
    const auto index = SendMessageW(list.control, CB_GETCURSEL, 0, 0);
    return index >= 0 && static_cast<std::size_t>(index) < list.rows.size() ? &list.rows[static_cast<std::size_t>(index)]
                                                                         : nullptr;
  }

  void startCapture() {
    capturing_ = true;
    setText(changeKey_, text_->cancel);
    setText(hint_, text_->pressKey);
  }

  void stopCapture() {
    capturing_ = false;
    setText(changeKey_, text_->changeKey);
    setText(hint_, "");
  }

  // Returns true when the message belonged to the choice and goes no further.
  bool capture(const MSG& message) {
    switch (message.message) {
      case WM_KEYDOWN:
      case WM_SYSKEYDOWN: {
        // Repeats of the key that pressed the button are not a choice.
        if (message.lParam & (1 << 30)) return true;
        const auto code = sidedKey(message);
        if (code == VK_ESCAPE) stopCapture();
        else choose(PushToTalkKey::Kind::keyboard, code);
        return true;
      }
      case WM_KEYUP:
      case WM_SYSKEYUP:
        // The release that pressed the button must still reach it.
        return message.wParam != VK_SPACE && message.wParam != VK_RETURN;
      case WM_XBUTTONDOWN:
        choose(PushToTalkKey::Kind::mouse, HIWORD(message.wParam));
        return true;
      default:
        return false;
    }
  }

  // Key messages name Control, Alt and Shift without their side.
  static std::uint16_t sidedKey(const MSG& message) {
    const bool extended = (message.lParam & (1 << 24)) != 0;
    switch (message.wParam) {
      case VK_CONTROL: return static_cast<std::uint16_t>(extended ? VK_RCONTROL : VK_LCONTROL);
      case VK_MENU: return static_cast<std::uint16_t>(extended ? VK_RMENU : VK_LMENU);
      case VK_SHIFT:
        return static_cast<std::uint16_t>(
            MapVirtualKeyW(static_cast<UINT>((message.lParam >> 16) & 0xFF), MAPVK_VSC_TO_VK_EX));
      default: return static_cast<std::uint16_t>(message.wParam);
    }
  }

  void choose(PushToTalkKey::Kind kind, std::uint16_t code) {
    const auto key = pushToTalkKeyFromCode(kind, KeyPlatform::windows, code);
    if (!key) {
      setText(hint_, text_->keyRefused);
      return;
    }
    stopCapture();
    controller_.setPushToTalkKey(key->name);
  }

  void command(int identifier, int notification) {
    if (identifier == IDCANCEL) {
      PostMessageW(window_, WM_CLOSE, 0, 0);
      return;
    }
    if (notification == CBN_CLOSEUP && identifier >= kLanguage && identifier <= kOutput) {
      // Posted: the selection of this very click may still be on its way.
      if (behind_) PostMessageW(window_, kCatchUp, 0, 0);
      return;
    }
    if (notification == CBN_SELCHANGE && identifier >= kLanguage && identifier <= kOutput) {
      if (identifier == kLanguage) {
        if (const auto* row = chosen(languages_)) controller_.setLanguage(row->id);
      } else if (identifier == kInput) {
        if (const auto* row = chosen(inputs_)) controller_.selectInput(row->id);
      } else if (const auto* row = chosen(outputs_)) {
        controller_.selectOutput(row->id);
      }
      return;
    }
    if (notification != BN_CLICKED) return;
    const auto checked = [](HWND control) { return SendMessageW(control, BM_GETCHECK, 0, 0) == BST_CHECKED; };
    if (identifier == kPushToTalk) controller_.setPushToTalk(checked(pushToTalk_));
    else if (identifier == kRemoveKey) {
      stopCapture();
      controller_.setPushToTalkKey(std::nullopt);
      // A disabled button would keep the focus and leave the keyboard nowhere.
      SetFocus(changeKey_);
    } else if (identifier == kChangeKey) {
      if (capturing_) stopCapture();
      else startCapture();
    } else if (identifier == kStartup) {
      controller_.setStartup(checked(startup_));
      changed_();  // The system answers at once; a refusal arrives as an alert.
    }
  }

  static LRESULT CALLBACK proc(HWND window, UINT message, WPARAM first, LPARAM second) {
    if (message == WM_NCCREATE) {
      const auto* creation = reinterpret_cast<const CREATESTRUCTW*>(second);
      SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(creation->lpCreateParams));
    }
    auto* self = reinterpret_cast<WindowsSettingsWindow*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (!self) return DefWindowProcW(window, message, first, second);
    try {
      switch (message) {
        case WM_COMMAND:
          self->command(LOWORD(first), HIWORD(first));
          return 0;
        case kCatchUp:
          self->behind_ = false;
          self->update(self->controller_.presentation());
          return 0;
        case WM_ACTIVATE:
          // Keys go elsewhere now, so the choice would never end.
          if (LOWORD(first) == WA_INACTIVE && self->capturing_) self->stopCapture();
          break;
        case WM_CLOSE:
          // Hidden now, destroyed by the tray right after.
          self->closed_ = true;
          self->capturing_ = false;
          ShowWindow(window, SW_HIDE);
          return 0;
        default:
          break;
      }
    } catch (const std::exception&) {
      // A name the system cannot convert must not end the process.
    }
    return DefWindowProcW(window, message, first, second);
  }

  TrayController& controller_;
  std::function<void()> changed_;
  const Strings* text_ = nullptr;
  HINSTANCE instance_ = nullptr;
  HWND window_ = nullptr;
  List languages_;
  List inputs_;
  List outputs_;
  HWND pushToTalk_ = nullptr;
  HWND key_ = nullptr;
  HWND changeKey_ = nullptr;
  HWND removeKey_ = nullptr;
  HWND hint_ = nullptr;
  HWND startup_ = nullptr;
  HWND startupNote_ = nullptr;
  WNDPROC switchBase_ = nullptr;
  HFONT font_ = nullptr;
  int dpi_ = 96;
  bool capturing_ = false;
  bool behind_ = false;
  bool closed_ = false;
};

}  // namespace monky::light::ui
