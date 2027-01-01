#pragma once

#include "platform/utf8.hpp"  // Defines NOMINMAX and WIN32_LEAN_AND_MEAN before <windows.h>.

#include <algorithm>
#include <cstddef>
#include <exception>
#include <string>

namespace monky::light::ui {

inline std::wstring controlText(const std::string& value) {
  try {
    return wideFromUtf8(value);
  } catch (const std::exception&) {
    return L"?";  // A name the system cannot convert must not end the process.
  }
}

inline std::wstring controlText(HWND control) {
  std::wstring current(static_cast<std::size_t>(std::max(GetWindowTextLengthW(control), 0)) + 1, L'\0');
  current.resize(static_cast<std::size_t>(
      std::max(GetWindowTextW(control, current.data(), static_cast<int>(current.size())), 0)));
  return current;
}

// Skips equal text, which would flicker and be read again by screen readers.
inline void setControlText(HWND control, const std::string& value) {
  const auto wanted = controlText(value);
  if (controlText(control) != wanted) SetWindowTextW(control, wanted.c_str());
}

// A switch that still is a check box to the system: the keyboard, the screen
// reader and the checked state stay native, and only the drawing changes.
class WindowsSwitch final {
 public:
  WindowsSwitch() = delete;

  // `control` is a BS_AUTOCHECKBOX button with its font already set. As in the
  // native check box, BS_LEFTTEXT puts the words first and the switch at the far
  // end, which aligns a column of them; without it the two stay together.
  static void attach(HWND control) {
    base_ = reinterpret_cast<WNDPROC>(
        SetWindowLongPtrW(control, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(&WindowsSwitch::proc)));
  }

  // The width that shows the whole label of a switch without BS_LEFTTEXT.
  static int width(HWND control) {
    const auto label = controlText(control);
    SIZE words{};
    if (const auto device = GetDC(control)) {
      const auto font = reinterpret_cast<HFONT>(SendMessageW(control, WM_GETFONT, 0, 0));
      const auto previous = font ? SelectObject(device, font) : nullptr;
      GetTextExtentPoint32W(device, label.c_str(), static_cast<int>(label.size()), &words);
      if (previous) SelectObject(device, previous);
      ReleaseDC(control, device);
    }
    return words.cx + MulDiv(34 + 2 + 8 + 4, static_cast<int>(GetDpiForSystem()), 96);
  }

  static bool on(HWND control) { return SendMessageW(control, BM_GETCHECK, 0, 0) == BST_CHECKED; }

  static void set(HWND control, bool wanted) {
    if (on(control) == wanted) return;
    SendMessageW(control, BM_SETCHECK, static_cast<WPARAM>(wanted ? BST_CHECKED : BST_UNCHECKED), 0);
  }

 private:
  static LRESULT CALLBACK proc(HWND control, UINT message, WPARAM first, LPARAM second) {
    if (!base_) return DefWindowProcW(control, message, first, second);
    if (message == WM_PAINT) {
      paint(control);
      return 0;
    }
    if (message == WM_ERASEBKGND) return 1;
    const auto result = CallWindowProcW(base_, control, message, first, second);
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

  static void paint(HWND control) {
    PAINTSTRUCT paint{};
    const auto screen = BeginPaint(control, &paint);
    if (!screen) return;
    const auto dpi = static_cast<int>(GetDpiForSystem());
    const auto scale = [dpi](int value) { return MulDiv(value, dpi, 96); };
    RECT area{};
    GetClientRect(control, &area);
    const auto device = CreateCompatibleDC(screen);
    const auto bitmap = CreateCompatibleBitmap(screen, area.right, area.bottom);
    if (device && bitmap) {
      const auto font = reinterpret_cast<HFONT>(SendMessageW(control, WM_GETFONT, 0, 0));
      const auto previousBitmap = SelectObject(device, bitmap);
      const auto previousFont = font ? SelectObject(device, font) : nullptr;
      // System colours, so a high-contrast theme keeps both states readable.
      FillRect(device, &area, GetSysColorBrush(COLOR_BTNFACE));
      const bool enabled = IsWindowEnabled(control) != FALSE;
      const bool checked = on(control);
      const int height = scale(18);
      const int width = scale(34);
      const bool wordsFirst = (GetWindowLongPtrW(control, GWL_STYLE) & BS_LEFTTEXT) != 0;
      const int start = wordsFirst ? area.right - width - scale(2) : area.left + scale(2);
      RECT track{start, (area.bottom - height) / 2, start + width, 0};
      track.bottom = track.top + height;
      const auto previousPen = SelectObject(device, GetStockObject(NULL_PEN));
      const auto previousBrush = SelectObject(
          device, GetSysColorBrush(!enabled ? COLOR_SCROLLBAR : checked ? COLOR_HIGHLIGHT : COLOR_GRAYTEXT));
      RoundRect(device, track.left, track.top, track.right, track.bottom, height, height);
      SelectObject(device, GetSysColorBrush(checked ? COLOR_HIGHLIGHTTEXT : COLOR_WINDOW));
      const int inset = scale(3);
      const int knob = height - 2 * inset;
      const int left = checked ? track.right - inset - knob : track.left + inset;
      Ellipse(device, left, track.top + inset, left + knob, track.top + inset + knob);
      SetBkMode(device, TRANSPARENT);
      SetTextColor(device, GetSysColor(enabled ? COLOR_BTNTEXT : COLOR_GRAYTEXT));
      const auto label = controlText(control);
      RECT words{area.left + scale(2), area.top, track.left - scale(8), area.bottom};
      if (!wordsFirst) words = {track.right + scale(8), area.top, area.right, area.bottom};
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

  // The system's own button procedure, the same for every check box.
  static inline WNDPROC base_ = nullptr;
};

}  // namespace monky::light::ui
