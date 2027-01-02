#include "ui/main_window_macos.hpp"
#include "ui/chat_panel_macos.hpp"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <cstddef>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace {

NSString* text(const std::string& value) {
  NSString* result = [NSString stringWithUTF8String:value.c_str()];
  return result ?: @"";
}

}  // namespace

// The window delegate, tree source and action target. It holds the window's
// state as an opaque pointer so the C++ header needs no Objective-C type.
@interface MonkyLightMainTarget
    : NSObject <NSWindowDelegate, NSTableViewDataSource, NSTableViewDelegate, NSMenuDelegate>
- (instancetype)initWithOwner:(void*)owner;
- (void)enter;
@end

// Return joins the chosen channel. A default button would do it too, but it
// would also take Return from the message field.
@interface MonkyLightTree : NSTableView
@end

@implementation MonkyLightTree
- (void)keyDown:(NSEvent*)event {
  if ([event.charactersIgnoringModifiers isEqualToString:@"\r"]) [(MonkyLightMainTarget*)self.target enter];
  else [super keyDown:event];
}
@end

namespace monky::light::ui {

struct MacMainWindow::Impl {
  TrayController& controller;
  std::function<void()> onSettings;
  std::function<void()> onClosed;
  MonkyLightMainTarget* target = nil;
  NSWindow* window = nil;
  NSTextField* muteLabel = nil;
  NSSwitch* mute = nil;
  NSTextField* deafenLabel = nil;
  NSSwitch* deafen = nil;
  NSButton* settings = nil;
  NSButton* reconnect = nil;
  NSButton* switchServer = nil;
  NSTextField* treeLabel = nil;
  MonkyLightTree* tree = nil;
  NSButton* joinButton = nil;
  NSButton* leaveButton = nil;
  std::unique_ptr<MacChatPanel> chat;
  NSTextField* status = nil;
  NSTextField* hint = nil;
  const Strings* strings = nullptr;
  std::vector<TreeRow> rows;
  std::string failure;
  bool canJoin = false;
  bool canLeave = false;
  bool closed = false;

  Impl(TrayController& value, std::function<void()> settingsCallback, std::function<void()> closedCallback)
      : controller(value), onSettings(std::move(settingsCallback)), onClosed(std::move(closedCallback)) {}

  void build(ChatController& chatController) {
    constexpr CGFloat width = 580;
    constexpr CGFloat height = 700;
    constexpr CGFloat margin = 12;
    constexpr CGFloat gap = 8;
    constexpr CGFloat inner = width - 2 * margin;
    constexpr CGFloat third = (inner - 2 * gap) / 3;
    const auto view = controller.presentation();
    strings = view.text;
    target = [[MonkyLightMainTarget alloc] initWithOwner:this];
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
                                         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                   NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                           backing:NSBackingStoreBuffered
                                             defer:NO];
    window.releasedWhenClosed = NO;
    window.delegate = target;
    window.contentMinSize = NSMakeSize(520, 560);
    NSView* content = window.contentView;
    const auto label = [&](NSView* parent, NSRect frame, NSAutoresizingMaskOptions mask) {
      NSTextField* field = [NSTextField labelWithString:@""];
      field.frame = frame;
      field.lineBreakMode = NSLineBreakByTruncatingTail;
      field.autoresizingMask = mask;
      [parent addSubview:field];
      return field;
    };
    const auto button = [&](NSView* parent, NSRect frame, NSAutoresizingMaskOptions mask, SEL action) {
      NSButton* control = [NSButton buttonWithTitle:@"" target:target action:action];
      control.frame = frame;
      control.autoresizingMask = mask;
      [parent addSubview:control];
      return control;
    };
    const auto toggle = [&](CGFloat y, SEL action) {
      NSSwitch* control = [[NSSwitch alloc] initWithFrame:NSMakeRect(margin, y, 42, 24)];
      control.target = target;
      control.action = action;
      control.autoresizingMask = NSViewMinYMargin;
      [content addSubview:control];
      return control;
    };
    // The controls keep their size; the tree and the chat take the rest.
    CGFloat y = height - margin - 24;
    // Placed side by side by arrangeSwitches(), once their words are known.
    mute = toggle(y, @selector(mute:));
    muteLabel = label(content, NSMakeRect(margin, y + 3, 0, 18), NSViewMinYMargin);
    deafen = toggle(y, @selector(deafen:));
    deafenLabel = label(content, NSMakeRect(margin, y + 3, 0, 18), NSViewMinYMargin);
    y -= gap + 28;
    settings = button(content, NSMakeRect(margin, y, third, 28), NSViewMinYMargin, @selector(settings:));
    reconnect = button(content, NSMakeRect(margin + third + gap, y, third, 28), NSViewMinYMargin, @selector(reconnect:));
    switchServer = button(content, NSMakeRect(margin + 2 * (third + gap), y, third, 28), NSViewMinYMargin,
                          @selector(switchServer:));
    y -= gap;

    constexpr CGFloat footer = margin + 2 * 18;
    status = label(content, NSMakeRect(margin, margin + 18, inner, 18), NSViewWidthSizable | NSViewMaxYMargin);
    hint = label(content, NSMakeRect(margin, margin, inner, 18), NSViewWidthSizable | NSViewMaxYMargin);
    hint.textColor = NSColor.secondaryLabelColor;

    NSSplitView* split = [[NSSplitView alloc] initWithFrame:NSMakeRect(0, footer + gap, width, y - footer - gap)];
    split.vertical = NO;
    split.dividerStyle = NSSplitViewDividerStyleThin;
    split.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    const CGFloat paneHeight = split.bounds.size.height / 2;
    NSView* pane = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, paneHeight)];
    treeLabel = label(pane, NSMakeRect(margin, paneHeight - 18, inner, 18), NSViewWidthSizable | NSViewMinYMargin);
    NSScrollView* scroll =
        [[NSScrollView alloc] initWithFrame:NSMakeRect(margin, 28 + 2 * gap, inner, paneHeight - 20 - 28 - 2 * gap)];
    scroll.hasVerticalScroller = YES;
    scroll.borderType = NSBezelBorder;
    scroll.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    tree = [[MonkyLightTree alloc] initWithFrame:scroll.contentView.bounds];
    NSTableColumn* column = [[NSTableColumn alloc] initWithIdentifier:@"row"];
    column.width = inner - 24;
    column.resizingMask = NSTableColumnAutoresizingMask;
    [tree addTableColumn:column];
    tree.columnAutoresizingStyle = NSTableViewUniformColumnAutoresizingStyle;
    tree.headerView = nil;
    tree.rowHeight = 22;
    tree.allowsMultipleSelection = NO;
    tree.dataSource = target;
    tree.delegate = target;
    tree.target = target;
    tree.doubleAction = @selector(doubleClick:);
    tree.menu = [[NSMenu alloc] init];
    tree.menu.autoenablesItems = NO;
    tree.menu.delegate = target;
    scroll.documentView = tree;
    [pane addSubview:scroll];
    joinButton = button(pane, NSMakeRect(margin, gap, third, 28), NSViewMaxYMargin, @selector(join:));
    leaveButton = button(pane, NSMakeRect(margin + third + gap, gap, third, 28), NSViewMaxYMargin, @selector(leave:));
    [split addSubview:pane];
    chat = std::make_unique<MacChatPanel>(chatController, *strings);
    chat->view().frame = NSMakeRect(0, 0, width, paneHeight);
    [split addSubview:chat->view()];
    [content addSubview:split];
    [split adjustSubviews];

    controller.showTree(true);
    update(view);
    [window center];
    focus();
    [window makeFirstResponder:tree];
  }

  void focus() {
    // An accessory application is not active on its own.
    [NSApp activateIgnoringOtherApps:YES];
    [window makeKeyAndOrderFront:nil];
  }

  std::optional<TreeRow> row(NSInteger index) const {
    if (index < 0 || static_cast<std::size_t>(index) >= rows.size()) return std::nullopt;
    return rows[static_cast<std::size_t>(index)];
  }

  bool joinable(const std::optional<TreeRow>& value) const {
    return canJoin && value && value->kind == TreeRow::Kind::channel && !value->current;
  }

  void enableJoin() { joinButton.enabled = joinable(row(tree.selectedRow)); }

  void join(const std::optional<TreeRow>& value) {
    if (joinable(value)) controller.join(value->id);
  }

  void update(const Presentation& view) {
    if (std::exchange(strings, view.text) != view.text) chat->relabel(*strings);
    window.title = text(view.serverName.empty() ? std::string(strings->application)
                                                : view.serverName + " · " + strings->application);
    muteLabel.stringValue = text(view.muteLabel);
    mute.accessibilityLabel = text(view.muteLabel);
    deafenLabel.stringValue = text(view.deafenLabel);
    deafen.accessibilityLabel = text(view.deafenLabel);
    arrangeSwitches();
    settings.title = text(strings->settings);
    reconnect.title = text(strings->reconnectNow);
    switchServer.title = text(strings->switchServer);
    treeLabel.stringValue = text(view.connected && view.channels.empty() ? strings->noChannels : strings->channels);
    tree.accessibilityLabel = text(strings->channels);
    joinButton.title = text(strings->joinChannel);
    leaveButton.title = text(strings->leaveChannel);
    status.stringValue = text(view.status);
    hint.stringValue = text(failure.empty() ? std::string(strings->staysNearClock) : failure);

    canJoin = view.canJoin;
    canLeave = view.canLeave;
    fill(serverTree(view));
    enableJoin();
    leaveButton.enabled = view.canLeave;
    mute.state = view.muteChecked ? NSControlStateValueOn : NSControlStateValueOff;
    mute.enabled = view.muteEnabled;
    deafen.state = view.deafenChecked ? NSControlStateValueOn : NSControlStateValueOff;
    deafen.enabled = view.deafenEnabled;
    switchServer.enabled = view.canSwitchServer;
  }

  // Each switch right before its words, which may also say who imposed it.
  void arrangeSwitches() {
    const CGFloat limit = window.contentView.bounds.size.width / 2;
    CGFloat x = mute.frame.origin.x;
    const auto place = [&](NSSwitch* control, NSTextField* field) {
      const CGFloat top = field.frame.origin.y;
      [control setFrameOrigin:NSMakePoint(x, control.frame.origin.y)];
      field.frame = NSMakeRect(x + 48, top, std::min<CGFloat>(field.intrinsicContentSize.width, limit - 68), 18);
      x = NSMaxX(field.frame) + 20;
    };
    place(mute, muteLabel);
    place(deafen, deafenLabel);
  }

  void fill(std::vector<TreeRow> wanted) {
    const auto selection = treeSelection(wanted, row(tree.selectedRow));
    const bool listed = wanted.size() == rows.size();
    NSMutableIndexSet* changed = [NSMutableIndexSet indexSet];
    for (std::size_t index = 0; listed && index < wanted.size(); ++index) {
      const auto& before = rows[index];
      const auto& now = wanted[index];
      if (!before.sameItem(now) || before.label != now.label || before.mark != now.mark ||
          before.current != now.current) {
        [changed addIndex:index];
      }
    }
    rows = std::move(wanted);
    if (!listed) [tree reloadData];
    else if (changed.count > 0) {
      [tree reloadDataForRowIndexes:changed columnIndexes:[NSIndexSet indexSetWithIndex:0]];
    }
    if (tree.selectedRow != static_cast<NSInteger>(selection)) {
      [tree selectRowIndexes:[NSIndexSet indexSetWithIndex:selection] byExtendingSelection:NO];
    }
  }

  NSView* draw(NSInteger index) {
    const auto value = row(index);
    if (!value) return nil;
    NSString* symbol = @"server.rack";
    NSColor* colour = NSColor.secondaryLabelColor;
    switch (value->mark) {
      case TreeRow::Mark::server: break;
      case TreeRow::Mark::channel: symbol = @"speaker.wave.2"; break;
      case TreeRow::Mark::currentChannel:
        symbol = @"speaker.wave.2.fill";
        colour = NSColor.systemGreenColor;
        break;
      case TreeRow::Mark::idle:
        symbol = @"person.fill";
        colour = NSColor.systemIndigoColor;
        break;
      case TreeRow::Mark::speaking:
        symbol = @"person.wave.2.fill";
        colour = NSColor.systemGreenColor;
        break;
      case TreeRow::Mark::muted:
        symbol = @"mic.slash.fill";
        colour = NSColor.systemRedColor;
        break;
      case TreeRow::Mark::deafened:
        symbol = @"speaker.slash.fill";
        colour = NSColor.systemRedColor;
        break;
    }
    const CGFloat indent = 4 + 18 * static_cast<CGFloat>(value->kind);
    const CGFloat width = tree.tableColumns.firstObject.width;
    NSTableCellView* cell = [[NSTableCellView alloc] initWithFrame:NSMakeRect(0, 0, width, 22)];
    NSImageView* image = [[NSImageView alloc] initWithFrame:NSMakeRect(indent, 3, 18, 16)];
    // The label already says the state, so the symbol is not read.
    image.image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
    image.contentTintColor = colour;
    image.accessibilityElement = NO;
    NSTextField* field = [NSTextField labelWithString:text(value->label)];
    field.frame = NSMakeRect(indent + 24, 2, width - indent - 24, 18);
    field.autoresizingMask = NSViewWidthSizable;
    field.lineBreakMode = NSLineBreakByTruncatingTail;
    if (value->current) field.font = [NSFont boldSystemFontOfSize:NSFont.systemFontSize];
    [cell addSubview:image];
    [cell addSubview:field];
    cell.imageView = image;
    cell.textField = field;
    return cell;
  }

  // What can be done with the row under the pointer: a channel or a person.
  void menu(NSMenu* menu) {
    [menu removeAllItems];
    const auto value = row(tree.clickedRow);
    if (!value || value->kind == TreeRow::Kind::server || value->self) return;
    const auto add = [&](const std::string& label, SEL action, bool enabled, id represented) {
      NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:text(label) action:action keyEquivalent:@""];
      item.target = target;
      item.enabled = enabled;
      item.representedObject = represented;
      [menu addItem:item];
      return item;
    };
    if (value->kind == TreeRow::Kind::channel) {
      add(strings->joinChannel, @selector(joinClicked:), joinable(value), text(value->id));
      add(strings->leaveChannel, @selector(leave:), value->current && canLeave, nil);
    } else if (!value->heard) {
      add(strings->volumeOnlyInCall, nullptr, false, nil);
    } else {
      add(strings->volume, nullptr, false, nil);
      for (const auto preset : kVolumePresets) {
        NSMenuItem* item =
            add(std::to_string(preset) + "%", @selector(volume:), true, @[ text(value->id), @(preset) ]);
        item.state = value->volume == preset ? NSControlStateValueOn : NSControlStateValueOff;
      }
    }
  }

  void closedByUser() {
    if (closed) return;
    closed = true;
    window.delegate = nil;
    // Released by the tray after this callback returns.
    if (onClosed) onClosed();
  }
};

MacMainWindow::MacMainWindow(TrayController& controller, ChatController& chat, std::function<void()> openSettings,
                             std::function<void()> closed)
    : impl_(std::make_unique<Impl>(controller, std::move(openSettings), std::move(closed))) {
  @autoreleasepool {
    impl_->build(chat);
  }
}

MacMainWindow::~MacMainWindow() {
  @autoreleasepool {
    impl_->controller.showTree(false);
    impl_->chat.reset();
    impl_->window.delegate = nil;
    impl_->tree.dataSource = nil;
    impl_->tree.delegate = nil;
    impl_->tree.menu.delegate = nil;
    [impl_->window orderOut:nil];
  }
}

bool MacMainWindow::closed() const { return impl_->closed; }

void MacMainWindow::focus() {
  @autoreleasepool {
    impl_->focus();
  }
}

void MacMainWindow::focusChat() {
  @autoreleasepool {
    impl_->chat->focus();
  }
}

void MacMainWindow::update(const Presentation& view) {
  @autoreleasepool {
    impl_->update(view);
  }
}

void MacMainWindow::updateChat(ChatChange change) { impl_->chat->update(change); }

void MacMainWindow::notice(const std::string& detail) {
  @autoreleasepool {
    impl_->failure = detail;
    impl_->hint.stringValue = text(detail);
  }
}

}  // namespace monky::light::ui

@implementation MonkyLightMainTarget {
  void* _owner;
}

- (instancetype)initWithOwner:(void*)owner {
  self = [super init];
  if (self) _owner = owner;
  return self;
}

- (monky::light::ui::MacMainWindow::Impl*)main {
  return static_cast<monky::light::ui::MacMainWindow::Impl*>(_owner);
}

- (NSInteger)numberOfRowsInTableView:(NSTableView*)table {
  (void)table;
  return static_cast<NSInteger>([self main]->rows.size());
}

- (NSView*)tableView:(NSTableView*)table viewForTableColumn:(NSTableColumn*)column row:(NSInteger)row {
  (void)table;
  (void)column;
  return [self main]->draw(row);
}

- (void)tableViewSelectionDidChange:(NSNotification*)notification {
  (void)notification;
  [self main]->enableJoin();
}

- (void)menuNeedsUpdate:(NSMenu*)menu {
  [self main]->menu(menu);
}

- (void)enter {
  [self main]->join([self main]->row([self main]->tree.selectedRow));
}

- (void)join:(id)sender {
  (void)sender;
  [self enter];
}

- (void)doubleClick:(id)sender {
  (void)sender;
  [self main]->join([self main]->row([self main]->tree.clickedRow));
}

- (void)joinClicked:(NSMenuItem*)sender {
  [self main]->controller.join([(NSString*)sender.representedObject UTF8String]);
}

- (void)volume:(NSMenuItem*)sender {
  NSArray* choice = sender.representedObject;
  [self main]->controller.setVolume([(NSString*)choice[0] UTF8String], [(NSNumber*)choice[1] intValue]);
}

- (void)leave:(id)sender {
  (void)sender;
  [self main]->controller.leave();
}

- (void)mute:(NSSwitch*)sender {
  [self main]->controller.setMuted(sender.state == NSControlStateValueOn);
}

- (void)deafen:(NSSwitch*)sender {
  [self main]->controller.setDeafened(sender.state == NSControlStateValueOn);
}

- (void)settings:(id)sender {
  (void)sender;
  [self main]->onSettings();
}

- (void)reconnect:(id)sender {
  (void)sender;
  [self main]->controller.reconnect();
}

- (void)switchServer:(id)sender {
  (void)sender;
  [self main]->controller.switchServer();
}

- (void)windowWillClose:(NSNotification*)notification {
  (void)notification;
  [self main]->closedByUser();
}

@end
