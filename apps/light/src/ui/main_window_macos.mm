#include "ui/main_window_macos.hpp"

#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <cstddef>
#include <string>
#include <utility>
#include <vector>

namespace {

NSString* text(const std::string& value) {
  NSString* result = [NSString stringWithUTF8String:value.c_str()];
  return result ?: @"";
}

}  // namespace

// The window delegate, list source and action target. It holds the window's
// state as an opaque pointer so the C++ header needs no Objective-C type.
@interface MonkyLightMainTarget : NSObject <NSWindowDelegate, NSTableViewDataSource, NSTableViewDelegate>
- (instancetype)initWithOwner:(void*)owner;
@end

namespace monky::light::ui {

struct MacMainWindow::Impl {
  TrayController& controller;
  std::function<void()> onChat;
  std::function<void()> onSettings;
  std::function<void()> onClosed;
  MonkyLightMainTarget* target = nil;
  NSWindow* window = nil;
  NSTextField* status = nil;
  NSTextField* channelsLabel = nil;
  NSTableView* channels = nil;
  NSButton* joinButton = nil;
  NSButton* leaveButton = nil;
  NSTextField* callLabel = nil;
  NSTableView* call = nil;
  NSTextField* muteLabel = nil;
  NSSwitch* mute = nil;
  NSTextField* deafenLabel = nil;
  NSSwitch* deafen = nil;
  NSButton* chat = nil;
  NSButton* settings = nil;
  NSButton* reconnect = nil;
  NSButton* switchServer = nil;
  NSTextField* hint = nil;
  std::vector<MenuEntry> rows;
  std::vector<std::string> channelText;
  std::vector<std::string> callText;
  std::string failure;
  bool canJoin = false;
  bool closed = false;

  Impl(TrayController& value, std::function<void()> chatCallback, std::function<void()> settingsCallback,
       std::function<void()> closedCallback)
      : controller(value),
        onChat(std::move(chatCallback)),
        onSettings(std::move(settingsCallback)),
        onClosed(std::move(closedCallback)) {}

  void build() {
    constexpr CGFloat width = 380;
    constexpr CGFloat height = 568;
    constexpr CGFloat margin = 16;
    constexpr CGFloat inner = width - 2 * margin;
    constexpr CGFloat half = (inner - 8) / 2;
    target = [[MonkyLightMainTarget alloc] initWithOwner:this];
    window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, width, height)
                                         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                   NSWindowStyleMaskMiniaturizable
                                           backing:NSBackingStoreBuffered
                                             defer:NO];
    window.releasedWhenClosed = NO;
    window.delegate = target;
    NSView* content = window.contentView;
    // Laid out from the top; AppKit counts from the bottom.
    CGFloat y = height - margin;
    const auto label = [&](CGFloat labelWidth) {
      NSTextField* field = [NSTextField labelWithString:@""];
      field.frame = NSMakeRect(margin, y - 18, labelWidth, 18);
      field.lineBreakMode = NSLineBreakByTruncatingTail;
      [content addSubview:field];
      return field;
    };
    const auto list = [&](CGFloat listHeight) {
      const auto frame = NSMakeRect(margin, y - listHeight, inner, listHeight);
      NSScrollView* scroll = [[NSScrollView alloc] initWithFrame:frame];
      scroll.hasVerticalScroller = YES;
      scroll.borderType = NSBezelBorder;
      NSTableView* table = [[NSTableView alloc] initWithFrame:scroll.contentView.bounds];
      NSTableColumn* column = [[NSTableColumn alloc] initWithIdentifier:@"line"];
      column.editable = NO;
      column.width = inner - 24;
      [table addTableColumn:column];
      table.headerView = nil;
      table.allowsMultipleSelection = NO;
      table.dataSource = target;
      table.delegate = target;
      scroll.documentView = table;
      [content addSubview:scroll];
      y -= listHeight + 8;
      return table;
    };
    const auto button = [&](CGFloat x, SEL action) {
      NSButton* control = [NSButton buttonWithTitle:@"" target:target action:action];
      control.frame = NSMakeRect(x, y - 28, half, 28);
      [content addSubview:control];
      return control;
    };
    const auto toggle = [&](NSTextField* __strong& caption, SEL action) {
      caption = label(inner - 60);
      NSSwitch* control = [[NSSwitch alloc] initWithFrame:NSMakeRect(width - margin - 42, y - 21, 42, 24)];
      control.target = target;
      control.action = action;
      [content addSubview:control];
      y -= 32;
      return control;
    };
    status = label(inner);
    y -= 28;
    channelsLabel = label(inner);
    y -= 22;
    channels = list(112);
    channels.target = target;
    channels.doubleAction = @selector(join:);
    joinButton = button(margin, @selector(join:));
    // Return joins the chosen channel.
    joinButton.keyEquivalent = @"\r";
    leaveButton = button(margin + half + 8, @selector(leave:));
    y -= 40;
    callLabel = label(inner);
    y -= 22;
    call = list(96);
    mute = toggle(muteLabel, @selector(mute:));
    deafen = toggle(deafenLabel, @selector(deafen:));
    y -= 4;
    chat = button(margin, @selector(chat:));
    settings = button(margin + half + 8, @selector(settings:));
    y -= 34;
    reconnect = button(margin, @selector(reconnect:));
    switchServer = button(margin + half + 8, @selector(switchServer:));
    y -= 38;
    hint = [NSTextField wrappingLabelWithString:@""];
    hint.frame = NSMakeRect(margin, y - 50, inner, 50);
    hint.textColor = NSColor.secondaryLabelColor;
    [content addSubview:hint];

    controller.showCallList(true);
    update(controller.presentation());
    [window center];
    focus();
  }

  void focus() {
    // An accessory application is not active on its own.
    [NSApp activateIgnoringOtherApps:YES];
    [window makeKeyAndOrderFront:nil];
  }

  const MenuEntry* chosen() const {
    const auto index = channels.selectedRow;
    return index >= 0 && static_cast<std::size_t>(index) < rows.size() ? &rows[static_cast<std::size_t>(index)]
                                                                       : nullptr;
  }

  void enableJoin() {
    const auto* channel = chosen();
    joinButton.enabled = canJoin && channel && !channel->selected;
  }

  void join() {
    const auto* channel = chosen();
    if (canJoin && channel && !channel->selected) controller.join(channel->id);
  }

  void update(const Presentation& view) {
    const auto& strings = *view.text;
    window.title = text(view.serverName.empty() ? std::string(strings.application)
                                                : view.serverName + " · " + strings.application);
    status.stringValue = text(view.status);
    channelsLabel.stringValue =
        text(view.connected && view.channels.empty() ? strings.noChannels : strings.channels);
    channels.accessibilityLabel = text(strings.channels);
    callLabel.stringValue = text(strings.inThisCall);
    call.accessibilityLabel = text(strings.inThisCall);
    joinButton.title = text(strings.joinChannel);
    leaveButton.title = text(strings.leaveChannel);
    muteLabel.stringValue = text(view.muteLabel);
    mute.accessibilityLabel = text(view.muteLabel);
    deafenLabel.stringValue = text(view.deafenLabel);
    deafen.accessibilityLabel = text(view.deafenLabel);
    chat.title = text(strings.textChat);
    settings.title = text(strings.settings);
    reconnect.title = text(strings.reconnectNow);
    switchServer.title = text(strings.switchServer);
    hint.stringValue = text(failure.empty() ? std::string(strings.staysNearClock) : failure);

    // The row the user chose stays chosen; at first, the channel of the call.
    const auto* before = chosen();
    const auto wanted = before ? before->id : std::string();
    const auto find = [&](auto matches) -> NSInteger {
      const auto found = std::find_if(view.channels.begin(), view.channels.end(), matches);
      return found == view.channels.end() ? -1 : static_cast<NSInteger>(found - view.channels.begin());
    };
    auto selection = find([&](const MenuEntry& channel) { return !wanted.empty() && channel.id == wanted; });
    if (selection < 0) selection = find([](const MenuEntry& channel) { return channel.selected; });
    if (selection < 0 && !view.channels.empty()) selection = 0;
    rows = view.channels;
    canJoin = view.canJoin;
    fill(channels, channelText, channelLines(view));
    if (selection >= 0 && channels.selectedRow != selection) {
      [channels selectRowIndexes:[NSIndexSet indexSetWithIndex:static_cast<NSUInteger>(selection)]
            byExtendingSelection:NO];
    }
    fill(call, callText, callLines(view));

    enableJoin();
    leaveButton.enabled = view.canLeave;
    mute.state = view.muteChecked ? NSControlStateValueOn : NSControlStateValueOff;
    mute.enabled = view.muteEnabled;
    deafen.state = view.deafenChecked ? NSControlStateValueOn : NSControlStateValueOff;
    deafen.enabled = view.deafenEnabled;
    chat.enabled = view.connected;
    switchServer.enabled = view.canSwitchServer;
  }

  static void fill(NSTableView* table, std::vector<std::string>& shown, std::vector<std::string> lines) {
    if (shown == lines) return;
    shown = std::move(lines);
    [table reloadData];
  }

  void closedByUser() {
    if (closed) return;
    closed = true;
    controller.showCallList(false);
    window.delegate = nil;
    // Released by the tray after this callback returns.
    if (onClosed) onClosed();
  }
};

MacMainWindow::MacMainWindow(TrayController& controller, std::function<void()> openChat,
                             std::function<void()> openSettings, std::function<void()> closed)
    : impl_(std::make_unique<Impl>(controller, std::move(openChat), std::move(openSettings), std::move(closed))) {
  @autoreleasepool {
    impl_->build();
  }
}

MacMainWindow::~MacMainWindow() {
  @autoreleasepool {
    // Only an open window still lists the call; a closed one already said so,
    // and another may have opened since.
    if (!impl_->closed) impl_->controller.showCallList(false);
    impl_->window.delegate = nil;
    for (NSTableView* table in @[ impl_->channels, impl_->call ]) {
      table.dataSource = nil;
      table.delegate = nil;
    }
    [impl_->window orderOut:nil];
  }
}

bool MacMainWindow::closed() const { return impl_->closed; }

void MacMainWindow::focus() {
  @autoreleasepool {
    impl_->focus();
  }
}

void MacMainWindow::update(const Presentation& view) {
  @autoreleasepool {
    impl_->update(view);
  }
}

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

- (const std::vector<std::string>&)linesOf:(NSTableView*)table {
  auto* main = [self main];
  return table == main->call ? main->callText : main->channelText;
}

- (NSInteger)numberOfRowsInTableView:(NSTableView*)table {
  return static_cast<NSInteger>([self linesOf:table].size());
}

- (id)tableView:(NSTableView*)table objectValueForTableColumn:(NSTableColumn*)column row:(NSInteger)row {
  (void)column;
  const auto& lines = [self linesOf:table];
  if (row < 0 || static_cast<std::size_t>(row) >= lines.size()) return @"";
  return text(lines[static_cast<std::size_t>(row)]);
}

- (void)tableViewSelectionDidChange:(NSNotification*)notification {
  auto* main = [self main];
  if (notification.object == main->channels) main->enableJoin();
}

- (void)join:(id)sender {
  (void)sender;
  [self main]->join();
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

- (void)chat:(id)sender {
  (void)sender;
  [self main]->onChat();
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
