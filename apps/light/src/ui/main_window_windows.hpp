#pragma once

#include "platform/utf8.hpp"  // Defines NOMINMAX and WIN32_LEAN_AND_MEAN before <windows.h>.
#include "ui/chat_panel_windows.hpp"
#include "ui/status_icon_windows.hpp"
#include "ui/switch_windows.hpp"
#include "ui/tray_controller.hpp"
#include "ui/windows_resources.h"

#include <commctrl.h>

#include <algorithm>
#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace monky::light::ui {

// The main window: the server as a tree of channels and the people in them, the
// controls of the call and the text chat. Like the settings panel, it keeps no
// state: it draws the tray's presentation and sends the tray's commands. Closing
// it leaves the Light running in the tray.
class WindowsMainWindow final {
 public:
  WindowsMainWindow(TrayController& controller, ChatController& chat, std::function<void()> openSettings,
                    std::function<void(const std::string&)> download)
      : controller_(controller), openSettings_(std::move(openSettings)), download_(std::move(download)) {
    INITCOMMONCONTROLSEX controls{sizeof(controls), ICC_TREEVIEW_CLASSES};
    InitCommonControlsEx(&controls);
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
    window_ = CreateWindowExW(0, kClassName, L"", WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, CW_USEDEFAULT, CW_USEDEFAULT,
                              scale(580), scale(700), nullptr, nullptr, instance_, this);
    if (!window_) {
      UnregisterClassW(kClassName, instance_);
      if (font_) DeleteObject(font_);
      throw std::runtime_error("Could not create the main window");
    }
    const auto view = controller_.presentation();
    try {
      build(chat, *view.text);
    } catch (...) {
      release();
      throw;
    }
    controller_.showTree(true);
    update(view);
    ShowWindow(window_, SW_SHOWNORMAL);
    SetForegroundWindow(window_);
    SetFocus(tree_);
  }

  ~WindowsMainWindow() {
    controller_.showTree(false);
    release();
  }

  WindowsMainWindow(const WindowsMainWindow&) = delete;
  WindowsMainWindow& operator=(const WindowsMainWindow&) = delete;

  // True once the user closed it; the tray then destroys this object.
  bool closed() const { return closed_; }

  void focus() {
    if (IsIconic(window_)) ShowWindow(window_, SW_RESTORE);
    SetForegroundWindow(window_);
  }

  void focusChat() { chat_->focus(); }

  // Interface thread, after the core reported a change in the chat.
  void updateChat(ChatChange change) { chat_->update(change); }

  // Interface thread, whenever the tray redraws. Only touches what changed.
  void update(const Presentation& view) {
    const auto& text = *view.text;
    if (std::exchange(text_, &text) != &text) chat_->relabel(text);
    setControlText(window_, view.serverName.empty() ? std::string(text.application)
                                                    : view.serverName + " · " + text.application);
    if (std::exchange(switchLabels_, view.muteLabel + view.deafenLabel) != view.muteLabel + view.deafenLabel) {
      setControlText(mute_, view.muteLabel);
      setControlText(deafen_, view.deafenLabel);
      layout();
    }
    setControlText(update_, view.updateLabel);
    if (std::exchange(updateVersion_, view.updateVersion) != view.updateVersion) {
      ShowWindow(update_, view.updateVersion.empty() ? SW_HIDE : SW_SHOWNA);
      layout();
    }
    setControlText(settings_, text.settings);
    setControlText(reconnect_, text.reconnectNow);
    setControlText(switchServer_, text.switchServer);
    setControlText(treeLabel_, view.connected && view.channels.empty() ? text.noChannels : text.channels);
    setControlText(join_, text.joinChannel);
    setControlText(leave_, text.leaveChannel);
    setControlText(status_, view.status);
    setControlText(hint_, text.staysNearClock);

    canJoin_ = view.canJoin;
    canLeave_ = view.canLeave;
    fill(serverTree(view));
    enableJoin();
    enable(leave_, view.canLeave);
    WindowsSwitch::set(mute_, view.muteChecked);
    enable(mute_, view.muteEnabled);
    WindowsSwitch::set(deafen_, view.deafenChecked);
    enable(deafen_, view.deafenEnabled);
    enable(switchServer_, view.canSwitchServer);
  }

  // Tab and the arrows for this window, from the tray's message loop.
  bool dialogMessage(MSG& message) {
    if (!window_ || (message.hwnd != window_ && !IsChild(window_, message.hwnd))) return false;
    return IsDialogMessageW(window_, &message) != FALSE;
  }

 private:
  static constexpr wchar_t kClassName[] = L"MonkyLightMain";
  static constexpr int kTree = 401;
  static constexpr int kJoin = 403;
  static constexpr int kLeave = 404;
  static constexpr int kMute = 405;
  static constexpr int kDeafen = 406;
  static constexpr int kSettings = 408;
  static constexpr int kReconnect = 409;
  static constexpr int kSwitchServer = 410;
  static constexpr int kUpdate = 411;
  // Rows of the tree's menu, which never reach WM_COMMAND.
  static constexpr UINT kMenuJoin = 1;
  static constexpr UINT kMenuLeave = 2;
  static constexpr UINT kMenuVolume = 10;

  int scale(int value) const { return MulDiv(value, dpi_, 96); }

  void release() {
    chat_.reset();
    if (window_) DestroyWindow(window_);
    window_ = nullptr;
    // The tree never frees the list it was given.
    if (images_) ImageList_Destroy(images_);
    UnregisterClassW(kClassName, instance_);
    if (font_) DeleteObject(font_);
  }

  HWND add(const wchar_t* type, DWORD style, int identifier = 0, DWORD extended = 0) {
    const auto control = CreateWindowExW(extended, type, L"", WS_CHILD | WS_VISIBLE | style, 0, 0, 0, 0, window_,
                                         reinterpret_cast<HMENU>(static_cast<INT_PTR>(identifier)), instance_, nullptr);
    if (control && font_) SendMessageW(control, WM_SETFONT, reinterpret_cast<WPARAM>(font_), TRUE);
    return control;
  }

  HWND button(int identifier) { return add(L"BUTTON", WS_TABSTOP | BS_PUSHBUTTON, identifier); }

  HWND toggle(int identifier) {
    const auto control = add(L"BUTTON", WS_TABSTOP | BS_AUTOCHECKBOX, identifier);
    if (control) WindowsSwitch::attach(control);
    return control;
  }

  // The order of creation is the order of Tab.
  void build(ChatController& chat, const Strings& text) {
    update_ = button(kUpdate);
    ShowWindow(update_, SW_HIDE);
    mute_ = toggle(kMute);
    deafen_ = toggle(kDeafen);
    settings_ = button(kSettings);
    reconnect_ = button(kReconnect);
    switchServer_ = button(kSwitchServer);
    // The tree takes its accessible name from the label right before it.
    treeLabel_ = add(L"STATIC", SS_NOPREFIX | SS_ENDELLIPSIS);
    tree_ = add(WC_TREEVIEWW, WS_TABSTOP | TVS_SHOWSELALWAYS | TVS_FULLROWSELECT | TVS_DISABLEDRAGDROP, kTree,
                WS_EX_CLIENTEDGE);
    if (!tree_) throw std::runtime_error("Could not create the channel tree");
    SendMessageW(tree_, TVM_SETEXTENDEDSTYLE, TVS_EX_DOUBLEBUFFER, TVS_EX_DOUBLEBUFFER);
    buildImages();
    join_ = button(kJoin);
    leave_ = button(kLeave);
    chat_ = std::make_unique<WindowsChatPanel>(chat, text, window_);
    text_ = &text;
    status_ = add(L"STATIC", SS_NOPREFIX | SS_ENDELLIPSIS);
    hint_ = add(L"STATIC", SS_NOPREFIX | SS_ENDELLIPSIS);
    layout();
  }

  // One image per TreeRow::Mark, in its order.
  void buildImages() {
    const int size = std::max(16, GetSystemMetrics(SM_CXSMICON));
    images_ = ImageList_Create(size, size, ILC_COLOR32 | ILC_MASK, 7, 0);
    if (!images_) return;
    const auto keep = [&](HICON icon) {
      // A missing image would shift the ones after it.
      if (!icon || ImageList_ReplaceIcon(images_, -1, icon) < 0) ImageList_SetImageCount(images_, static_cast<UINT>(ImageList_GetImageCount(images_)) + 1);
      if (icon) DestroyIcon(icon);
    };
    keep(static_cast<HICON>(LoadImageW(instance_, MAKEINTRESOURCEW(MONKY_PROGRAM_ICON), IMAGE_ICON, size, size, 0)));
    keep(drawIcon(kOffline, false, true));
    keep(drawIcon(kInCall, false, true));
    keep(drawIcon(kIdle, false));
    keep(drawIcon(kSpeaking, false));
    keep(drawIcon(kSilenced, false));
    keep(drawIcon(kSilenced, true));
    SendMessageW(tree_, TVM_SETIMAGELIST, TVSIL_NORMAL, reinterpret_cast<LPARAM>(images_));
  }

  void layout() {
    if (!hint_) return;
    RECT client{};
    GetClientRect(window_, &client);
    const int margin = scale(12);
    const int gap = scale(8);
    const int row = scale(28);
    const int line = scale(18);
    const int width = client.right - 2 * margin;
    const auto place = [&](HWND control, int column, int columns, int top, int height) {
      const int each = (width - gap * (columns - 1)) / columns;
      MoveWindow(control, margin + column * (each + gap), top, each, height, FALSE);
    };
    int top = margin;
    if (!updateVersion_.empty()) {
      place(update_, 0, 1, top, row);
      top += row + gap;
    }
    // Side by side and as wide as their words, which may also say who imposed them.
    const int deafenWidth = std::min(WindowsSwitch::width(deafen_), width / 2);
    const int muteWidth = std::min(WindowsSwitch::width(mute_), width - deafenWidth - scale(20));
    const int deafenLeft = margin + muteWidth + scale(20);
    MoveWindow(mute_, margin, top, muteWidth, scale(26), FALSE);
    MoveWindow(deafen_, deafenLeft, top, deafenWidth, scale(26), FALSE);
    top += scale(26) + gap;
    place(settings_, 0, 3, top, row);
    place(reconnect_, 1, 3, top, row);
    place(switchServer_, 2, 3, top, row);
    top += row + gap;
    const int footer = client.bottom - margin - 2 * line;
    place(status_, 0, 1, footer, line);
    place(hint_, 0, 1, footer + line, line);
    place(treeLabel_, 0, 1, top, line);
    top += line;
    // The tree and the chat share what is left.
    const int shared = std::max(0, footer - gap - top - row - 2 * gap);
    const int tree = shared * 9 / 20;
    place(tree_, 0, 1, top, tree);
    top += tree + gap;
    place(join_, 0, 3, top, row);
    place(leave_, 1, 3, top, row);
    top += row + gap;
    chat_->move(margin, top, width, shared - tree);
    RedrawWindow(window_, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
  }

  // Changes the rows in place while the same ones are listed, which neither
  // flickers nor scrolls; an arrival or departure lists them again.
  void fill(std::vector<TreeRow> rows) {
    const bool same = rows.size() == rows_.size() &&
                      std::equal(rows.begin(), rows.end(), rows_.begin(),
                                 [](const TreeRow& left, const TreeRow& right) { return left.sameItem(right); });
    if (same) {
      for (std::size_t index = 0; index < rows.size(); ++index) {
        const auto& before = rows_[index];
        const auto& now = rows[index];
        if (before.label != now.label || before.mark != now.mark || before.current != now.current) draw(index, now);
      }
      rows_ = std::move(rows);
      return;
    }
    const auto chosen = chosenRow();
    const auto wanted = treeSelection(rows, chosen);
    // By position, since the first visible row may be the one that left.
    const auto first = reinterpret_cast<HTREEITEM>(SendMessageW(tree_, TVM_GETNEXTITEM, TVGN_FIRSTVISIBLE, 0));
    const auto top = static_cast<std::size_t>(std::find(items_.begin(), items_.end(), first) - items_.begin());
    const bool scrolled = top < items_.size();
    filling_ = true;
    SendMessageW(tree_, WM_SETREDRAW, FALSE, 0);
    SendMessageW(tree_, TVM_DELETEITEM, 0, reinterpret_cast<LPARAM>(TVI_ROOT));
    rows_ = std::move(rows);
    items_.clear();
    HTREEITEM server = TVI_ROOT;
    HTREEITEM channel = TVI_ROOT;
    for (const auto& row : rows_) {
      auto label = controlText(row.label);
      TVINSERTSTRUCTW entry{};
      entry.hParent = row.kind == TreeRow::Kind::server ? TVI_ROOT : row.kind == TreeRow::Kind::channel ? server : channel;
      entry.hInsertAfter = TVI_LAST;
      entry.item = describe(row, label);
      const auto item = reinterpret_cast<HTREEITEM>(SendMessageW(tree_, TVM_INSERTITEMW, 0, reinterpret_cast<LPARAM>(&entry)));
      if (row.kind == TreeRow::Kind::server) server = item;
      if (row.kind == TreeRow::Kind::channel) channel = item;
      items_.push_back(item);
    }
    for (const auto item : items_) SendMessageW(tree_, TVM_EXPAND, TVE_EXPAND, reinterpret_cast<LPARAM>(item));
    SendMessageW(tree_, TVM_SELECTITEM, TVGN_CARET, reinterpret_cast<LPARAM>(items_[wanted]));
    if (scrolled) {
      const auto item = items_[std::min(top, items_.size() - 1)];
      SendMessageW(tree_, TVM_SELECTITEM, TVGN_FIRSTVISIBLE, reinterpret_cast<LPARAM>(item));
    }
    SendMessageW(tree_, WM_SETREDRAW, TRUE, 0);
    InvalidateRect(tree_, nullptr, TRUE);
    filling_ = false;
  }

  static TVITEMW describe(const TreeRow& row, std::wstring& label) {
    TVITEMW item{};
    item.mask = TVIF_TEXT | TVIF_IMAGE | TVIF_SELECTEDIMAGE | TVIF_STATE;
    item.pszText = label.data();
    item.iImage = static_cast<int>(row.mark);
    item.iSelectedImage = item.iImage;
    item.stateMask = TVIS_BOLD;
    item.state = static_cast<UINT>(row.current ? TVIS_BOLD : 0);
    return item;
  }

  void draw(std::size_t index, const TreeRow& row) {
    auto label = controlText(row.label);
    auto item = describe(row, label);
    item.mask |= TVIF_HANDLE;
    item.hItem = items_[index];
    SendMessageW(tree_, TVM_SETITEMW, 0, reinterpret_cast<LPARAM>(&item));
  }

  std::optional<TreeRow> rowOf(HTREEITEM item) const {
    const auto found = std::find(items_.begin(), items_.end(), item);
    if (!item || found == items_.end()) return std::nullopt;
    return rows_[static_cast<std::size_t>(found - items_.begin())];
  }

  std::optional<TreeRow> chosenRow() const {
    return rowOf(reinterpret_cast<HTREEITEM>(SendMessageW(tree_, TVM_GETNEXTITEM, TVGN_CARET, 0)));
  }

  // A disabled control would keep the focus and leave the keyboard nowhere.
  void enable(HWND control, bool wanted) {
    if (!wanted && GetFocus() == control) SetFocus(tree_);
    if ((IsWindowEnabled(control) != FALSE) != wanted) EnableWindow(control, wanted);
  }

  bool joinable(const std::optional<TreeRow>& row) const {
    return canJoin_ && row && row->kind == TreeRow::Kind::channel && !row->current;
  }

  void enableJoin() { enable(join_, joinable(chosenRow())); }

  void join(const std::optional<TreeRow>& row) {
    if (joinable(row)) controller_.join(row->id);
  }

  void command(int identifier, int notification) {
    if (identifier == IDOK) {
      // Enter: the chosen channel, the message, or the button with the focus.
      const auto focused = GetFocus();
      if (focused == tree_) join(chosenRow());
      else if (chat_->owns(focused)) chat_->submit();
      else if (focused && GetParent(focused) == window_) SendMessageW(focused, BM_CLICK, 0, 0);
      return;
    }
    if (notification != BN_CLICKED) return;
    switch (identifier) {
      case kJoin: join(chosenRow()); break;
      case kLeave: controller_.leave(); break;
      case kMute: controller_.setMuted(WindowsSwitch::on(mute_)); break;
      case kDeafen: controller_.setDeafened(WindowsSwitch::on(deafen_)); break;
      case kSettings: openSettings_(); break;
      case kReconnect: controller_.reconnect(); break;
      case kSwitchServer: controller_.switchServer(); break;
      case kUpdate: download_(updateVersion_); break;
      default: break;
    }
  }

  LRESULT notified(const NMHDR& header) {
    if (header.hwndFrom != tree_) return 0;
    if (header.code == TVN_SELCHANGEDW) {
      if (!filling_) enableJoin();
    } else if (header.code == TVN_ITEMEXPANDINGW) {
      // Everyone stays in sight, so a row never closes.
      return reinterpret_cast<const NMTREEVIEWW&>(header).action == TVE_COLLAPSE ? TRUE : FALSE;
    } else if (header.code == NM_DBLCLK) {
      POINT cursor{};
      GetCursorPos(&cursor);
      join(rowAt(cursor));
      return TRUE;
    }
    return 0;
  }

  std::optional<TreeRow> rowAt(POINT screen) const {
    TVHITTESTINFO hit{};
    hit.pt = screen;
    ScreenToClient(tree_, &hit.pt);
    const auto item = reinterpret_cast<HTREEITEM>(SendMessageW(tree_, TVM_HITTEST, 0, reinterpret_cast<LPARAM>(&hit)));
    return hit.flags & (TVHT_ONITEM | TVHT_ONITEMRIGHT | TVHT_ONITEMINDENT) ? rowOf(item) : std::nullopt;
  }

  // What can be done with a channel or a person, from the mouse or the menu key.
  void menu(LPARAM position) {
    POINT point{static_cast<short>(LOWORD(position)), static_cast<short>(HIWORD(position))};
    std::optional<TreeRow> row;
    if (position == -1) {
      row = chosenRow();
      RECT area{};
      *reinterpret_cast<HTREEITEM*>(&area) =
          reinterpret_cast<HTREEITEM>(SendMessageW(tree_, TVM_GETNEXTITEM, TVGN_CARET, 0));
      if (!SendMessageW(tree_, TVM_GETITEMRECT, TRUE, reinterpret_cast<LPARAM>(&area))) area = {};
      point = {area.left, area.bottom};
      ClientToScreen(tree_, &point);
    } else {
      row = rowAt(point);
    }
    if (!row || row->kind == TreeRow::Kind::server || row->self) return;
    const auto popup = CreatePopupMenu();
    if (!popup) return;
    const auto append = [&](UINT identifier, const std::string& label, bool enabled, bool checked = false) {
      AppendMenuW(popup, static_cast<UINT>(MF_STRING | (enabled ? MF_ENABLED : MF_GRAYED) | (checked ? MF_CHECKED : 0)),
                  identifier, controlText(label).c_str());
    };
    if (row->kind == TreeRow::Kind::channel) {
      append(kMenuJoin, text_->joinChannel, joinable(row));
      append(kMenuLeave, text_->leaveChannel, row->current && canLeave_);
    } else if (!row->heard) {
      append(0, text_->volumeOnlyInCall, false);
    } else {
      append(0, text_->volume, false);
      for (std::size_t index = 0; index < kVolumePresets.size(); ++index) {
        append(kMenuVolume + static_cast<UINT>(index), std::to_string(kVolumePresets[index]) + "%", true,
               row->volume == kVolumePresets[index]);
      }
    }
    const auto chosen = static_cast<UINT>(
        TrackPopupMenuEx(popup, TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY, point.x, point.y, window_, nullptr));
    DestroyMenu(popup);
    if (chosen == kMenuJoin) join(row);
    else if (chosen == kMenuLeave) controller_.leave();
    else if (chosen >= kMenuVolume) controller_.setVolume(row->id, kVolumePresets[chosen - kMenuVolume]);
  }

  static LRESULT CALLBACK proc(HWND window, UINT message, WPARAM first, LPARAM second) {
    if (message == WM_NCCREATE) {
      const auto* creation = reinterpret_cast<const CREATESTRUCTW*>(second);
      SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(creation->lpCreateParams));
    }
    auto* self = reinterpret_cast<WindowsMainWindow*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (!self) return DefWindowProcW(window, message, first, second);
    try {
      switch (message) {
        case WM_COMMAND:
          self->command(LOWORD(first), HIWORD(first));
          return 0;
        case WM_NOTIFY:
          return self->notified(*reinterpret_cast<const NMHDR*>(second));
        case WM_CONTEXTMENU:
          if (reinterpret_cast<HWND>(first) != self->tree_) break;
          self->menu(second);
          return 0;
        case WM_SIZE:
          if (first != SIZE_MINIMIZED) self->layout();
          return 0;
        case WM_GETMINMAXINFO:
          reinterpret_cast<MINMAXINFO*>(second)->ptMinTrackSize = {self->scale(520), self->scale(560)};
          return 0;
        case WM_CLOSE:
          // Hidden now, destroyed by the tray right after.
          self->closed_ = true;
          ShowWindow(window, SW_HIDE);
          return 0;
        case WM_ACTIVATE:
          // Back from another window, the keyboard returns to where it was.
          if (LOWORD(first) == WA_INACTIVE) self->focused_ = GetFocus();
          else if (self->focused_ && HIWORD(first) == 0) {
            SetFocus(IsWindowEnabled(self->focused_) ? self->focused_ : self->tree_);
            return 0;
          }
          break;
        default:
          break;
      }
    } catch (const std::exception&) {
      // A failed window or name must not end the process.
    }
    return DefWindowProcW(window, message, first, second);
  }

  TrayController& controller_;
  std::function<void()> openSettings_;
  std::function<void(const std::string&)> download_;
  std::string updateVersion_;
  std::unique_ptr<WindowsChatPanel> chat_;
  const Strings* text_ = nullptr;
  HINSTANCE instance_ = nullptr;
  HWND window_ = nullptr;
  HWND update_ = nullptr;
  HWND mute_ = nullptr;
  HWND deafen_ = nullptr;
  HWND settings_ = nullptr;
  HWND reconnect_ = nullptr;
  HWND switchServer_ = nullptr;
  HWND treeLabel_ = nullptr;
  HWND tree_ = nullptr;
  HWND join_ = nullptr;
  HWND leave_ = nullptr;
  HWND status_ = nullptr;
  HWND hint_ = nullptr;
  HWND focused_ = nullptr;
  HIMAGELIST images_ = nullptr;
  // The tree as drawn: one item per row, in the same order.
  std::vector<TreeRow> rows_;
  std::vector<HTREEITEM> items_;
  std::string switchLabels_;
  HFONT font_ = nullptr;
  int dpi_ = 96;
  bool canJoin_ = false;
  bool canLeave_ = false;
  bool filling_ = false;
  bool closed_ = false;
};

}  // namespace monky::light::ui
